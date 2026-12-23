// @vitest-environment jsdom
/**
 * Plan 1.2 Task 3 — conflict integrity (I1, I5, m6, M2 guard).
 *
 * Listening done on a conflicted book is always offered, a resolve queued
 * offline never overwrites newer listening from another device, and a
 * resolve racing a flush never raises a second prompt.
 */
import { render, screen } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { expect, it, vi } from 'vitest';
import type { ProgressRecord } from '../../src/core/sync/records';
import ConflictPrompt from '../../src/ui/components/ConflictPrompt.svelte';
import { controllerState, library, openResult as openResultStore } from '../../src/ui/stores/app';
import { ASK, BOOK, bootDevice, newDevice, openPlain, remoteRecord, totalMs, type Device } from './devices';
import { FakeDrive } from './fakeDrive';

/**
 * B listens to 10 % and syncs, then (offline) to 50 %. A then listens to
 * 80 % and syncs. B relaunches online: its startup flush records the
 * conflict while the book isn't open on B.
 */
async function diverge(drive: FakeDrive) {
  const a = newDevice('A');
  const b = newDevice('B');
  let app = await bootDevice(drive, b, ASK);
  await openPlain(app);
  const total = totalMs();
  const at = (f: number) => Math.round(total * f);
  await app.ctx.controller.seekBook(at(0.1));
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  drive.offline = true;
  await app.ctx.controller.seekBook(at(0.5));
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush(); // the change-triggered flush fails too; the write stays queued
  drive.offline = false;

  app = await bootDevice(drive, a, ASK);
  await openPlain(app);
  await app.ctx.controller.seekBook(at(0.8));
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();

  app = await bootDevice(drive, b, ASK);
  await app.ctx.sync.flush();
  expect(remoteRecord(drive)!.pendingConflict?.length).toBe(1);
  return { a, b, app, at, total };
}

/** B's local listening at `pos` while the conflict is pending (kept local-only). */
async function listenLocally(app: Awaited<ReturnType<typeof bootDevice>>, pos: number, partFileId = BOOK) {
  await app.ctx.sync.save({ bookId: BOOK, partFileId, partOffsetMs: pos, bookPositionMs: pos, speed: 1, finished: false });
}

/**
 * Once armed, the first content read of `name` is answered from Drive's state
 * at that moment but delivered only on `release()` — a flush that read the
 * record just before a concurrent write. Patch before boot, arm after.
 */
function holdFirstRead(drive: FakeDrive, name: string) {
  const inner = drive.fetch;
  let armed = false;
  let held = false;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  Object.defineProperty(drive, 'fetch', {
    value: (async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const id = drive.appDataId(name);
      if (armed && !held && id && url.includes(`/files/${id}?alt=media`)) {
        held = true;
        const response = await inner(input, init);
        await gate;
        return response;
      }
      return inner(input, init);
    }) as typeof fetch,
  });
  return { arm: () => (armed = true), held: () => held, release: () => release() };
}

const positions = (entries: Array<{ bookPositionMs: number }>) => entries.map((e) => e.bookPositionMs).sort((x, y) => x - y);

it('offline listening on a conflicted book is offered as an entry', async () => {
  const drive = new FakeDrive();
  const { b, at } = await diverge(drive);
  let app = await bootDevice(drive, b, ASK);
  await listenLocally(app, at(0.95));

  // Offline: the local copy carries the conflict, so opening prompts and play is refused.
  drive.offline = true;
  const offline = await app.ctx.openBook(get(library).books[BOOK]!);
  expect(offline.kind).toBe('conflict');
  if (offline.kind === 'conflict') {
    expect(positions(offline.entries)).toEqual([at(0.5), at(0.8), at(0.95)]);
  }
  await app.ctx.controller.togglePlay();
  expect(app.player.calls).not.toContain('play');
  expect(get(controllerState)!.awaitingDecision).toBe(true);
  drive.offline = false;

  // Back online: the 95 % listening is still one of the choices.
  app = await bootDevice(drive, b as Device, ASK);
  const online = await app.ctx.openBook(get(library).books[BOOK]!);
  expect(online.kind).toBe('conflict');
  if (online.kind === 'conflict') {
    expect(positions(online.entries)).toEqual([at(0.5), at(0.8), at(0.95)]);
    const mine = online.entries.find((e) => e.bookPositionMs === at(0.95))!;
    expect(mine.deviceId).toBe((await b.kv.get<{ id: string }>('device'))!.id);
    // Plan 1.2 Task 13 (M2): the prompt says this listening never reached Drive.
    expect(mine.offline).toBe(true);
    expect(online.entries.filter((e) => e.offline)).toHaveLength(1);
  }
});

it('a resolve queued offline does not overwrite newer listening from another device', async () => {
  const drive = new FakeDrive();
  const { a, b, at } = await diverge(drive);
  let app = await bootDevice(drive, b, ASK);
  drive.offline = true;
  await app.ctx.sync.resolve(BOOK, { bookPositionMs: at(0.5), partFileId: BOOK, partOffsetMs: at(0.5) });
  await app.ctx.sync.flush();
  drive.offline = false;

  // A listens on to 30 % meanwhile.
  app = await bootDevice(drive, a, ASK);
  await app.ctx.sync.save({ bookId: BOOK, partFileId: BOOK, partOffsetMs: at(0.3), bookPositionMs: at(0.3), speed: 1, finished: false });
  await app.ctx.sync.flush();
  const aWrote = remoteRecord(drive)!;
  expect(aWrote.bookPositionMs).toBe(at(0.3));

  // B comes online: its queued resolve meets a changed remote → a fresh conflict, not an overwrite.
  app = await bootDevice(drive, b, ASK);
  await app.ctx.sync.flush();
  const rec = remoteRecord(drive)!;
  expect(rec.bookPositionMs).toBe(at(0.3));
  expect(rec.deviceId).toBe((await a.kv.get<{ id: string }>('device'))!.id);
  expect(rec.pendingConflict?.map((e) => e.bookPositionMs)).toContain(at(0.5));
});

it('resolve and a startup flush do not create a second prompt', async () => {
  const drive = new FakeDrive();
  const { b, at } = await diverge(drive);
  const hold = holdFirstRead(drive, `progress/${BOOK}.json`);
  const app = await bootDevice(drive, b, ASK);
  await app.ctx.sync.flush();
  // A stale write from this device is still queued (it raced the merge).
  const stale: ProgressRecord = {
    ...remoteRecord(drive)!,
    bookPositionMs: at(0.6),
    partOffsetMs: at(0.6),
    deviceId: (await b.kv.get<{ id: string }>('device'))!.id,
    updatedAt: new Date().toISOString(),
  };
  delete stale.pendingConflict;
  await b.kv.set(`syncq/progress/${BOOK}.json`, { text: JSON.stringify(stale), baseVersion: 'stale-version' });

  // The flush reads the conflicted record; the user resolves before it acts on it.
  hold.arm();
  const flushing = app.ctx.sync.flush();
  await vi.waitFor(() => expect(hold.held()).toBe(true));
  const resolving = app.ctx.sync.resolve(BOOK, { bookPositionMs: at(0.8), partFileId: BOOK, partOffsetMs: at(0.8) });
  await new Promise((r) => setTimeout(r, 50));
  hold.release();
  await Promise.all([flushing, resolving]);
  await app.ctx.sync.flush();

  expect(remoteRecord(drive)!.pendingConflict ?? []).toEqual([]);
  expect(remoteRecord(drive)!.bookPositionMs).toBe(at(0.8));
  expect((await app.ctx.sync.open(BOOK)).kind).toBe('ok');
});

it('ConflictPrompt renders with a single entry', () => {
  const record: ProgressRecord = {
    schemaVersion: 1,
    bookId: BOOK,
    partFileId: BOOK,
    partOffsetMs: 90_000,
    bookPositionMs: 90_000,
    speed: 1,
    finished: false,
    updatedAt: '2026-12-20T10:00:00Z',
    deviceId: 'dev-a',
    deviceName: 'Android',
  };
  const entry = { bookPositionMs: 90_000, partFileId: BOOK, partOffsetMs: 90_000, deviceId: 'dev-a', deviceName: 'Android', listenedAt: record.updatedAt };
  render(ConflictPrompt, { props: { result: { kind: 'conflict', record, entries: [entry] } } });
  expect(screen.getByText(/Resume from 1:30 on Android\?/)).toBeInTheDocument();
  expect(screen.getAllByRole('button')).toHaveLength(1);
});

it('the device heading a conflict keeps the other entries when it writes again', async () => {
  const drive = new FakeDrive();
  const { a, at } = await diverge(drive); // remote: A at 80 % (head), B's 50 % pending
  const app = await bootDevice(drive, a, ASK);
  await app.ctx.sync.save({ bookId: BOOK, partFileId: BOOK, partOffsetMs: at(0.3), bookPositionMs: at(0.3), speed: 1, finished: false });
  await app.ctx.sync.flush();
  const rec = remoteRecord(drive)!;
  expect(rec.pendingConflict?.map((e) => e.bookPositionMs)).toContain(at(0.5));
  expect((await app.ctx.sync.open(BOOK)).kind).toBe('conflict');
});

// ---- final review, Important 2: a stale decision answer never lands on another book.

const OTHER = 'f-tww';

it('a conflict choice whose resolve is slow does not move a book opened meanwhile', async () => {
  const drive = new FakeDrive();
  const { b, at } = await diverge(drive);
  const app = await bootDevice(drive, b, ASK);
  const opened = await app.ctx.openBook(get(library).books[BOOK]!);
  expect(opened.kind).toBe('conflict');
  if (opened.kind !== 'conflict') return;
  const chosen = opened.entries.find((e) => e.bookPositionMs === at(0.8))!;

  const realResolve = app.ctx.sync.resolve.bind(app.ctx.sync);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  vi.spyOn(app.ctx.sync, 'resolve').mockImplementation(async (...args) => {
    await gate;
    return realResolve(...args);
  });
  const choosing = app.ctx.services.chooseConflict(chosen);
  const other = await app.ctx.openBook(get(library).books[OTHER]!);
  expect(other.kind).not.toBe('superseded');
  const otherMs = get(controllerState)!.bookMs;
  release();
  await choosing;
  expect(get(controllerState)!.bookId).toBe(OTHER);
  expect(get(controllerState)!.bookMs).toBe(otherMs);
});

it('a conflict choice made before a native place came back is asked again, with that place in it', async () => {
  const drive = new FakeDrive();
  const { b, at } = await diverge(drive);
  const app = await bootDevice(drive, b, ASK);
  const opened = await app.ctx.openBook(get(library).books[BOOK]!);
  if (opened.kind !== 'conflict') throw new Error(opened.kind);
  const listenedAt = new Date(Date.now() + 1_000).toISOString();
  const kept = { partFileId: BOOK, partOffsetMs: at(0.6), bookPositionMs: at(0.6), speed: 1, finished: false, listenedAt, base: null };
  await app.ctx.sync.takeBack({ bookId: BOOK, known: null, kept });

  await app.ctx.services.chooseConflict(opened.entries.find((e) => e.bookPositionMs === at(0.8))!);
  const asked = get(openResultStore);
  if (asked?.kind !== 'conflict') throw new Error(`${asked?.kind}`);
  expect(asked.entries.map((e) => e.bookPositionMs)).toEqual([at(0.6), at(0.8), at(0.5)]);
  expect(get(controllerState)!.awaitingDecision).toBe(true);
  expect(remoteRecord(drive)!.pendingConflict?.length).toBe(1);

  await app.ctx.services.chooseConflict(asked.entries[0]!);
  expect(get(openResultStore)).toBeNull();
  expect(get(controllerState)!.bookMs).toBe(at(0.6));
  await vi.waitFor(() => expect(remoteRecord(drive)!.bookPositionMs).toBe(at(0.6)));
});

it('an other-device result never replaces a pending conflict', async () => {
  const drive = new FakeDrive();
  const { b } = await diverge(drive);
  const app = await bootDevice(drive, b, ASK);
  const opened = await app.ctx.openBook(get(library).books[BOOK]!);
  expect(opened.kind).toBe('conflict');
  if (opened.kind !== 'conflict') return;
  app.ctx.controller.requestDecision({ kind: 'other-device', local: null, remote: opened.record });
  expect(get(openResultStore)?.kind).toBe('conflict');
});

it('a foreground re-check that returns after a conflict was raised leaves the prompt up', async () => {
  const drive = new FakeDrive();
  const { b, at } = await diverge(drive);
  const app = await bootDevice(drive, b, ASK);
  // Resolve so the book opens plainly, then hold the re-check's read.
  const first = await app.ctx.openBook(get(library).books[BOOK]!);
  if (first.kind !== 'conflict') throw new Error('expected a conflict');
  await app.ctx.services.chooseConflict(first.entries.find((e) => e.bookPositionMs === at(0.8))!);
  await app.ctx.sync.flush();
  const realOpen = app.ctx.sync.open.bind(app.ctx.sync);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const spy = vi.spyOn(app.ctx.sync, 'open').mockImplementation(async (id) => {
    const result = await realOpen(id);
    await gate;
    return result.kind === 'ok' ? { ...result, record: { ...result.record, bookPositionMs: at(0.2) } } : result;
  });
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.waitFor(() => expect(spy).toHaveBeenCalled());
  spy.mockRestore();
  // Meanwhile a flush records a conflict for the open book.
  const conflict = { kind: 'conflict' as const, record: first.record, entries: first.entries };
  app.ctx.controller.requestDecision(conflict);
  release();
  await new Promise((r) => setTimeout(r, 20));
  expect(get(openResultStore)?.kind).toBe('conflict');
  expect(get(controllerState)!.awaitingDecision).toBe(true);
});

it('marking finished offline keeps a queued position, so a moved-on remote still prompts (final review)', async () => {
  const drive = new FakeDrive();
  const b = newDevice('B');
  const bApp = await bootDevice(drive, b, ASK);
  await openPlain(bApp);
  const at = (f: number) => Math.round(totalMs() * f);
  await bApp.ctx.controller.seekBook(at(0.1));
  await bApp.ctx.controller.saveNow();
  await bApp.ctx.sync.flush();
  // B listens offline to 50 %; the write stays queued.
  drive.offline = true;
  await bApp.ctx.controller.seekBook(at(0.5));
  await bApp.ctx.controller.saveNow();
  await bApp.ctx.sync.flush();
  const bSync = bApp.ctx.sync;
  // A, online, listens to 80 %.
  drive.offline = false;
  const aApp = await bootDevice(drive, newDevice('A'), ASK);
  await openPlain(aApp);
  await aApp.ctx.controller.seekBook(at(0.8));
  await aApp.ctx.controller.saveNow();
  await aApp.ctx.sync.flush();
  // B, still offline, marks the book finished; then comes online.
  drive.offline = true;
  await bSync.setFinished(BOOK, true, BOOK);
  drive.offline = false;
  await bSync.flush();
  const rec = remoteRecord(drive)!;
  const positions = [rec.bookPositionMs, ...(rec.pendingConflict ?? []).map((e) => e.bookPositionMs)];
  expect(positions).toContain(at(0.5)); // B's listening was not dropped
  expect(positions).toContain(at(0.8));
  expect(rec.pendingConflict?.length ?? 0).toBeGreaterThan(0); // more than 30 s apart: prompted
});

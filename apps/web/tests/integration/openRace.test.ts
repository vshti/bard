// @vitest-environment jsdom
/**
 * Plan 1.2 Task 2 (C1): two book opens in flight. The later tap wins; the
 * earlier open's late result changes nothing — not the player, not the
 * prompt, and not book B's record on Drive.
 */
import { get } from 'svelte/store';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProgressRecord } from '../../src/core/sync/records';
import { controllerState, library, openResult } from '../../src/ui/stores/app';
import { BOOK, bootDevice, newDevice, openPlain, totalMs } from './devices';
import { FakeDrive } from './fakeDrive';

const OTHER = 'f-tww';

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});

const rec = (drive: FakeDrive, bookId: string): ProgressRecord | null => {
  const f = drive.appData(`progress/${bookId}.json`);
  return f ? (JSON.parse(f.text) as ProgressRecord) : null;
};

/** Device A listens to both books, so Drive holds a record for each. Returns the positions. */
async function seedBothBooks(drive: FakeDrive): Promise<{ posA: number; posB: number }> {
  const app = await bootDevice(drive, newDevice('A'));
  await openPlain(app);
  const posA = Math.round(totalMs() * 0.7);
  await app.ctx.controller.seekBook(posA);
  await app.ctx.controller.saveNow();
  await app.ctx.openBook(get(library).books[OTHER]!);
  const posB = Math.round(get(controllerState)!.totalMs * 0.2);
  await app.ctx.controller.seekBook(posB);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  expect(rec(drive, BOOK)!.bookPositionMs).toBe(posA);
  expect(rec(drive, OTHER)!.bookPositionMs).toBe(posB);
  return { posA, posB };
}

/**
 * Wraps the FakeDrive (patch before boot) so that, once `arm()`ed, requests
 * for `fileId` wait until `release()`. Startup reads the file too, so arm
 * after boot.
 */
function holdFile(drive: FakeDrive, fileId: string): { arm: () => void; release: () => void; held: () => boolean } {
  const inner = drive.fetch;
  let open = true;
  let waiting = false;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  Object.defineProperty(drive, 'fetch', {
    value: (async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!open && url.includes(`/files/${encodeURIComponent(fileId)}`)) {
        waiting = true;
        await gate;
      }
      return inner(input, init);
    }) as typeof fetch,
  });
  return {
    arm: () => {
      open = false;
    },
    release: () => {
      open = true;
      release();
    },
    held: () => waiting,
  };
}

it('a late open result for book A does not touch book B', async () => {
  const drive = new FakeDrive();
  const { posB } = await seedBothBooks(drive);
  const hold = holdFile(drive, drive.appDataId(`progress/${BOOK}.json`)!);
  const app = await bootDevice(drive, newDevice('B'));
  hold.arm();

  const openA = app.ctx.openBook(get(library).books[BOOK]!);
  await vi.waitFor(() => expect(hold.held()).toBe(true));
  const resultB = await app.ctx.openBook(get(library).books[OTHER]!);
  expect(resultB.kind).toBe('ok');
  hold.release();
  expect((await openA).kind).toBe('superseded');

  const st = get(controllerState)!;
  expect(st.bookId).toBe(OTHER);
  expect(st.bookMs).toBe(posB);
  const versionBefore = drive.appData(`progress/${OTHER}.json`)!.version;
  await app.ctx.controller.saveIfChanged();
  await app.ctx.sync.flush();
  expect(rec(drive, OTHER)!.bookPositionMs).toBe(posB);
  expect(drive.appData(`progress/${OTHER}.json`)!.version).toBe(versionBefore);
});

it('a late conflict for A does not prompt while B is open', async () => {
  const drive = new FakeDrive();
  const { posA } = await seedBothBooks(drive);
  const conflicted: ProgressRecord = {
    ...rec(drive, BOOK)!,
    pendingConflict: [
      {
        bookPositionMs: posA - 120_000,
        partFileId: BOOK,
        partOffsetMs: posA - 120_000,
        deviceId: 'dev-c',
        deviceName: 'C',
        listenedAt: new Date(Date.now() - 60_000).toISOString(),
      },
    ],
  };
  drive.writeAppData(`progress/${BOOK}.json`, JSON.stringify(conflicted));
  const hold = holdFile(drive, drive.appDataId(`progress/${BOOK}.json`)!);
  const app = await bootDevice(drive, newDevice('B'));
  hold.arm();

  const openA = app.ctx.openBook(get(library).books[BOOK]!);
  await vi.waitFor(() => expect(hold.held()).toBe(true));
  await app.ctx.openBook(get(library).books[OTHER]!);
  hold.release();
  expect((await openA).kind).toBe('superseded');
  expect(get(openResult)).toBeNull();
  expect(get(controllerState)!.awaitingDecision).toBe(false);
  expect(get(controllerState)!.bookId).toBe(OTHER);
});

it('foreground re-check applies a newer same-device record while paused', async () => {
  const drive = new FakeDrive();
  const device = newDevice('B');
  const app = await bootDevice(drive, device);
  await openPlain(app);
  await app.ctx.controller.seekBook(Math.round(totalMs() * 0.1));
  await app.ctx.controller.saveNow();
  await vi.waitFor(() => expect(rec(drive, BOOK)).not.toBeNull());

  // A second window on this same device listens further while this one is hidden.
  setVisibility('hidden');
  const later = Math.round(totalMs() * 0.5);
  const mine = rec(drive, BOOK)!;
  drive.writeAppData(
    `progress/${BOOK}.json`,
    JSON.stringify({ ...mine, bookPositionMs: later, partOffsetMs: later, updatedAt: new Date(Date.now() + 60_000).toISOString() }),
  );

  setVisibility('visible');
  await vi.waitFor(() => expect(get(controllerState)!.bookMs).toBe(later));
  expect(get(openResult)).toBeNull();
  expect(get(controllerState)!.awaitingDecision).toBe(false);
});

it('a tap on a book still being indexed does not overtake a later tap (plan 1.2 Task 16 smoke)', async () => {
  // Found by the demo smoke test: openBook awaited index.ensure before the
  // controller took its generation, so a slow-to-index first tap reached the
  // controller last and won.
  const drive = new FakeDrive();
  const { posB } = await seedBothBooks(drive);
  const app = await bootDevice(drive, newDevice('A'));
  const realEnsure = app.ctx.index.ensure.bind(app.ctx.index);
  let releaseA!: () => void;
  const gateA = new Promise<void>((r) => (releaseA = r));
  vi.spyOn(app.ctx.index, 'ensure').mockImplementation(async (book) => {
    if (book.id === BOOK) await gateA;
    return realEnsure(book);
  });
  const lib = get(library);
  const first = app.ctx.openBook(lib.books[BOOK]!);
  const second = await app.ctx.openBook(lib.books[OTHER]!);
  expect(second.kind).not.toBe('superseded');
  releaseA();
  expect((await first).kind).toBe('superseded');
  expect(get(controllerState)!.bookId).toBe(OTHER);
  expect(get(controllerState)!.bookMs).toBe(posB);
});

it('a tap on something else that is no audiobook: the slow one does not reach the player', async () => {
  const drive = new FakeDrive();
  await seedBothBooks(drive);
  const app = await bootDevice(drive, newDevice('A'));
  await app.ctx.openBook(get(library).books[OTHER]!);
  const realEnsure = app.ctx.index.ensure.bind(app.ctx.index);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  vi.spyOn(app.ctx.index, 'ensure').mockImplementation(async (book) => {
    await gate;
    return realEnsure(book);
  });
  const slow = app.ctx.openBook(get(library).books[BOOK]!);
  app.ctx.dropOpening();
  release();
  expect((await slow).kind).toBe('superseded');
  expect(get(controllerState)!.bookId).toBe(OTHER);
});

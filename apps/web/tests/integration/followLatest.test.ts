// @vitest-environment jsdom
/**
 * Plan 1.5 Task 2 — Bard continues from the newest listening by itself.
 *
 * Two devices share one FakeDrive through the real app. They run one at a
 * time (see `devices.ts`); where both must act at once, a second sync engine
 * stands in for the other device. The controller's own edge cases are in
 * `tests/core/player/followLast.test.ts`.
 */
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConflictEntry, ProgressRecord } from '../../src/core/sync/records';
import { pickLatest } from '../../src/core/sync/latest';
import { SyncEngine } from '../../src/core/sync/syncEngine';
import type { PositionMove } from '../../src/core/player/controller';
import type { KeyValueStore } from '../../src/platform/types';
import { controllerState, library, openResult, positionMove, resetAppContext, settings } from '../../src/ui/stores/app';
import { ASK, BOOK, bootDevice, newDevice, remoteRecord, totalMs, type Device } from './devices';
import { FakeDrive } from './fakeDrive';
import type { BootedApp } from './harness';

const OTHER = 'f-tww';
const FILE = `progress/${BOOK}.json`;

/** The clock every booted device stamps its records with. */
let clock = 0;
const setTime = (hhmm: string) => (clock = Date.parse(`2026-12-21T${hhmm}:00.000Z`));
const boot = (drive: FakeDrive, device: Device, opts = {}) =>
  bootDevice(drive, device, { now: () => new Date(clock), ...opts });

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

const rejections: unknown[] = [];
const onRejection = (e: unknown) => rejections.push(e);
beforeEach(() => {
  rejections.length = 0;
  process.on('unhandledRejection', onRejection);
});
afterEach(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  process.off('unhandledRejection', onRejection);
  expect(rejections).toEqual([]);
});

const open = (app: BootedApp, id = BOOK) => app.ctx.openBook(get(library).books[id]!);
const at = (f: number) => Math.round(totalMs() * f);
const place = () => get(controllerState)!.bookMs;
const moved = (app: BootedApp): PositionMove | null => get(app.ctx.controller.moved);
/** Uploads to appDataFolder so far (progress is the only file written after boot). */
const writes = (drive: FakeDrive) => drive.requests.filter((r) => r.url.includes('/upload/')).length;

async function listen(app: BootedApp, f: number): Promise<number> {
  const pos = at(f);
  await app.ctx.controller.seekBook(pos);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  return pos;
}

/** B listens to 10 % at 10:00, A to 80 % at 11:00. */
async function aAhead(drive: FakeDrive) {
  const a = newDevice('A');
  const b = newDevice('B');
  setTime('10:00');
  let app = await boot(drive, b);
  await open(app);
  const early = await listen(app, 0.1);
  setTime('11:00');
  app = await boot(drive, a);
  await open(app);
  const ahead = await listen(app, 0.8);
  const half = at(0.5); // `at` needs an open book
  setTime('12:00');
  return { a, b, early, ahead, half };
}

/** Holds requests that match until `release()`. Patch before boot, arm after. */
function holdDrive(drive: FakeDrive) {
  const inner = drive.fetch;
  let match: ((url: string, method: string) => boolean) | null = null;
  let held = false;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  Object.defineProperty(drive, 'fetch', {
    value: (async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (match?.(url, init?.method ?? 'GET')) {
        match = null;
        held = true;
        await gate;
      }
      return inner(input, init);
    }) as typeof fetch,
  });
  return {
    nextRead: () => (match = (url) => url.includes(`/files/${drive.appDataId(FILE)}?alt=media`)),
    held: () => held,
    release: () => release(),
  };
}

it('opens at the newer position from another device without asking', async () => {
  const drive = new FakeDrive();
  const { b, early, ahead } = await aAhead(drive);
  const app = await boot(drive, b);
  const result = await open(app);
  expect(result.kind).toBe('ok');
  expect(place()).toBe(ahead);
  expect(get(openResult)).toBeNull();
  expect(get(controllerState)!.awaitingDecision).toBe(false);
  expect(moved(app)).toMatchObject({
    bookId: BOOK,
    toMs: ahead,
    deviceName: remoteRecord(drive)!.deviceName,
    previous: { bookPositionMs: early },
  });
});

it('a late offline upload does not beat newer listening', async () => {
  const drive = new FakeDrive();
  const a = newDevice('A');
  const b = newDevice('B');
  setTime('09:00');
  let app = await boot(drive, b);
  await open(app);
  await listen(app, 0.1);
  setTime('10:00');
  drive.offline = true;
  await listen(app, 0.5);
  drive.offline = false;
  setTime('11:00');
  app = await boot(drive, a);
  await open(app);
  const ahead = await listen(app, 0.8);

  setTime('12:00');
  app = await boot(drive, b);
  await app.ctx.sync.flush();
  expect(remoteRecord(drive)!.pendingConflict).toHaveLength(1);
  await open(app);
  expect(place()).toBe(ahead);
  await app.ctx.sync.flush(); // the answer uploads behind the open book (N2)
  expect(remoteRecord(drive)!.pendingConflict).toBeUndefined();
  app = await boot(drive, a);
  await open(app);
  expect(place()).toBe(ahead);
  expect(moved(app)).toBeNull();
});

it("this device's newer offline listening wins, and reaches Drive", async () => {
  const drive = new FakeDrive();
  const { a, b, half } = await aAhead(drive);
  const app = await boot(drive, b);
  drive.offline = true;
  await app.ctx.sync.save({ bookId: BOOK, partFileId: BOOK, partOffsetMs: half, bookPositionMs: half, speed: 1, finished: false });
  drive.offline = false;
  setTime('13:00');
  await app.ctx.sync.flush();
  await open(app);
  expect(place()).toBe(half);
  expect(moved(app)).toBeNull();
  await app.ctx.sync.flush();
  expect(remoteRecord(drive)).toMatchObject({ bookPositionMs: half, listenedAt: '2026-12-21T12:00:00.000Z' });
  expect(remoteRecord(drive)!.pendingConflict).toBeUndefined();
  const back = await boot(drive, a);
  await open(back);
  expect(place()).toBe(half);
});

it('marking finished elsewhere does not move the position', async () => {
  const drive = new FakeDrive();
  const { a, b, ahead, half } = await aAhead(drive);
  // B listens offline at 12:00; A only marks the book finished at 13:00.
  let app = await boot(drive, b);
  drive.offline = true;
  await app.ctx.sync.save({ bookId: BOOK, partFileId: BOOK, partOffsetMs: half, bookPositionMs: half, speed: 1, finished: false });
  await app.ctx.sync.flush();
  drive.offline = false;
  setTime('13:00');
  app = await boot(drive, a);
  await app.ctx.services.markFinished(BOOK, true);
  await app.ctx.sync.flush();
  expect(remoteRecord(drive)).toMatchObject({ finished: true, bookPositionMs: ahead });

  setTime('14:00');
  app = await boot(drive, b);
  await open(app);
  expect(place()).toBe(half);
  expect(moved(app)).toBeNull();
  await app.ctx.sync.flush();
  expect(remoteRecord(drive)).toMatchObject({ finished: true, bookPositionMs: half });
});

it('a conflict while playing neither pauses nor jumps, and the next open elsewhere sees this position', async () => {
  const drive = new FakeDrive();
  const { a, b } = await aAhead(drive);
  const app = await boot(drive, b);
  await open(app);
  app.player.emitState('playing');
  // A moves on; B's next save meets it.
  const theirs = { ...remoteRecord(drive)!, bookPositionMs: at(0.95), partOffsetMs: at(0.95), listenedAt: '2026-12-21T12:30:00.000Z', updatedAt: '2026-12-21T12:30:00.000Z' };
  drive.writeAppData(FILE, JSON.stringify(theirs));
  setTime('12:31');
  app.player.emitPosition(0, at(0.3));
  app.player.calls.length = 0;
  await app.ctx.controller.saveNow();
  await vi.waitFor(() => {
    expect(remoteRecord(drive)!.bookPositionMs).toBe(at(0.3));
    expect(remoteRecord(drive)!.pendingConflict).toBeUndefined();
  });
  expect(app.player.calls).toEqual([]);
  expect(get(controllerState)).toMatchObject({ playing: true, bookMs: at(0.3), awaitingDecision: false });
  expect(get(openResult)).toBeNull();
  expect(moved(app)?.toMs).not.toBe(at(0.95));
  await app.ctx.sync.flush();

  setTime('13:00');
  const other = await boot(drive, a);
  await open(other);
  expect(place()).toBe(at(0.3));
});

it('Undo goes back and the other device follows it', async () => {
  const drive = new FakeDrive();
  const { a, b, early, ahead } = await aAhead(drive);
  const app = await boot(drive, b);
  await open(app);
  expect(place()).toBe(ahead);
  await app.ctx.controller.undoMove();
  expect(place()).toBe(early);
  expect(moved(app)).toBeNull();
  await vi.waitFor(() => expect(remoteRecord(drive)!.bookPositionMs).toBe(early));
  await app.ctx.sync.flush();
  const before = writes(drive);
  setVisibility('hidden');
  await app.ctx.sync.flush();
  expect(writes(drive)).toBe(before);

  setTime('13:00');
  const other = await boot(drive, a);
  await open(other);
  expect(place()).toBe(early);
  expect(moved(other)).toMatchObject({ toMs: early, previous: { bookPositionMs: ahead } });
});

it('opening and closing a followed book writes nothing to Drive', async () => {
  const drive = new FakeDrive();
  const { b, ahead } = await aAhead(drive);
  const app = await boot(drive, b);
  const before = drive.appData(FILE)!;
  await open(app);
  expect(place()).toBe(ahead);
  setVisibility('hidden');
  await new Promise((r) => setTimeout(r, 0));
  await open(app, OTHER);
  await app.ctx.sync.flush();
  expect(drive.appData(FILE)).toEqual(before);
});

it('play is refused until the position is known', async () => {
  const drive = new FakeDrive();
  const { b, ahead } = await aAhead(drive);
  const hold = holdDrive(drive);
  const app = await boot(drive, b);
  const realAdopt = app.ctx.sync.adopt.bind(app.ctx.sync);
  vi.spyOn(app.ctx.sync, 'adopt').mockImplementation((r) => {
    hold.nextRead(); // the answer's own look at Drive
    return realAdopt(r);
  });
  const opening = open(app);
  await vi.waitFor(() => expect(hold.held()).toBe(true));
  expect(get(controllerState)!.awaitingDecision).toBe(true);
  expect(get(openResult)).toBeNull();
  await app.ctx.controller.togglePlay();
  expect(app.player.calls).not.toContain('play');
  hold.release();
  await opening;
  expect(place()).toBe(ahead);
  await app.ctx.controller.togglePlay();
  expect(app.player.calls).toContain('play');
});

it('if recording the answer fails, the prompt appears', async () => {
  const drive = new FakeDrive();
  const { b, ahead } = await aAhead(drive);
  const app = await boot(drive, b);
  vi.spyOn(app.ctx.sync, 'adopt').mockRejectedValue(new Error('disk full'));
  const result = await open(app);
  expect(result.kind).toBe('other-device');
  expect(get(openResult)?.kind).toBe('other-device');
  expect(get(controllerState)!.awaitingDecision).toBe(true);
  expect(remoteRecord(drive)!.bookPositionMs).toBe(ahead);
});

it('two devices answering the same conflict agree and do not loop', async () => {
  const drive = new FakeDrive();
  const { b, ahead } = await aAhead(drive);
  // A third device's older listening collided with A's: both sides must answer.
  const pending: ConflictEntry = { bookPositionMs: 60_000, partFileId: BOOK, partOffsetMs: 60_000, deviceId: 'dev-c', deviceName: 'C', listenedAt: '2026-12-21T09:00:00.000Z' };
  const hold = holdDrive(drive);
  const app = await boot(drive, b);
  drive.writeAppData(FILE, JSON.stringify({ ...remoteRecord(drive)!, pendingConflict: [pending] }));
  const map = new Map<string, unknown>();
  const kv: KeyValueStore = {
    get: async <T>(k: string) => map.get(k) as T | undefined,
    set: async (k, v) => void map.set(k, v),
    del: async (k) => void map.delete(k),
    keys: async (p) => [...map.keys()].filter((k) => k.startsWith(p)),
  };
  const other = new SyncEngine(app.ctx.remote, kv, { id: 'dev-d', name: 'D' }, () => new Date(clock));

  const realResolve = app.ctx.sync.resolve.bind(app.ctx.sync);
  const resolves = vi.spyOn(app.ctx.sync, 'resolve').mockImplementation((...args) => {
    hold.nextRead();
    return realResolve(...args);
  });
  const before = writes(drive);
  const opening = open(app);
  await vi.waitFor(() => expect(hold.held()).toBe(true));
  // D answers first, while B's answer waits for Drive.
  const theirs = await other.open(BOOK);
  if (theirs.kind !== 'conflict') throw new Error(`expected a conflict, got ${theirs.kind}`);
  const { latest } = pickLatest(theirs, other.deviceId);
  await other.resolve(BOOK, latest, { listenedAt: latest.listenedAt });
  hold.release();
  expect((await opening).kind).toBe('ok');
  await app.ctx.sync.flush();

  expect(resolves).toHaveBeenCalledTimes(1); // B weighed again and had nothing left to write
  expect(writes(drive)).toBe(before + 1);
  expect(place()).toBe(ahead);
  expect((await other.open(BOOK)).kind).toBe('ok');
  setVisibility('hidden');
  setVisibility('visible');
  await app.ctx.controller.recheck();
  await app.ctx.sync.flush();
  expect(writes(drive)).toBe(before + 1);
  expect(remoteRecord(drive)).toMatchObject({ bookPositionMs: ahead, deviceId: 'dev-d' });
});

it('a book opened meanwhile is not moved', async () => {
  const drive = new FakeDrive();
  const { b } = await aAhead(drive);
  const hold = holdDrive(drive);
  const app = await boot(drive, b);
  const realAdopt = app.ctx.sync.adopt.bind(app.ctx.sync);
  vi.spyOn(app.ctx.sync, 'adopt').mockImplementation((r) => {
    hold.nextRead();
    return realAdopt(r);
  });
  const first = open(app);
  await vi.waitFor(() => expect(hold.held()).toBe(true));
  await open(app, OTHER);
  hold.release();
  expect((await first).kind).toBe('superseded');
  expect(get(controllerState)).toMatchObject({ bookId: OTHER, bookMs: 0, awaitingDecision: false });
  expect(moved(app)).toBeNull();
});

it('coming back to the foreground follows a move made elsewhere, also when it arrives during an answer', async () => {
  const drive = new FakeDrive();
  const { b } = await aAhead(drive);
  const hold = holdDrive(drive);
  const app = await boot(drive, b);
  await open(app);
  const move = (f: number, time: string) =>
    drive.writeAppData(FILE, JSON.stringify({ ...remoteRecord(drive)!, bookPositionMs: at(f), partOffsetMs: at(f), listenedAt: `2026-12-21T${time}:00.000Z`, updatedAt: `2026-12-21T${time}:00.000Z` } satisfies ProgressRecord));
  setVisibility('hidden');
  move(0.6, '12:10');
  setVisibility('visible');
  await vi.waitFor(() => expect(place()).toBe(at(0.6)));
  expect(get(openResult)).toBeNull();

  const realAdopt = app.ctx.sync.adopt.bind(app.ctx.sync);
  vi.spyOn(app.ctx.sync, 'adopt').mockImplementationOnce((r) => {
    hold.nextRead();
    return realAdopt(r);
  });
  move(0.7, '12:20');
  setVisibility('visible');
  await vi.waitFor(() => expect(hold.held()).toBe(true));
  move(0.9, '12:30');
  setVisibility('visible'); // the gate is closed: this look must wait, not be dropped
  hold.release();
  await vi.waitFor(() => expect(place()).toBe(at(0.9)));
  expect(get(controllerState)!.awaitingDecision).toBe(false);
});

it('with the setting off, the prompt appears', async () => {
  const drive = new FakeDrive();
  const { b } = await aAhead(drive);
  const app = await boot(drive, b, ASK);
  expect((await open(app)).kind).toBe('other-device');
  expect(get(openResult)?.kind).toBe('other-device');
  expect(moved(app)).toBeNull();
});

it('an old settings.json without the field follows', async () => {
  const drive = new FakeDrive();
  const { b, ahead } = await aAhead(drive);
  const { followLastPosition: _dropped, ...old } = JSON.parse(drive.appData('settings.json')!.text) as Record<string, unknown>;
  drive.writeAppData('settings.json', JSON.stringify(old));
  await b.kv.set('settings', old);
  const app = await boot(drive, b);
  expect(get(settings).followLastPosition).toBe(true);
  expect((await open(app)).kind).toBe('ok');
  expect(place()).toBe(ahead);
});

it('Task 3: the store shows the move, and the services undo or dismiss it', async () => {
  const drive = new FakeDrive();
  const { b, early, ahead } = await aAhead(drive);
  let app = await boot(drive, b);
  expect(get(positionMove)).toBeNull();
  await open(app);
  expect(get(positionMove)).toMatchObject({ bookId: BOOK, toMs: ahead });
  app.ctx.services.dismissMove();
  expect(get(positionMove)).toBeNull();
  expect(place()).toBe(ahead);

  setTime('13:00');
  const c = newDevice('C');
  app = await boot(drive, c);
  await open(app);
  const back = await listen(app, 0.3);
  setTime('14:00');
  app = await boot(drive, b);
  await open(app);
  expect(get(positionMove)).toMatchObject({ toMs: back });
  await app.ctx.services.undoMove();
  expect(get(positionMove)).toBeNull();
  expect(place()).toBe(ahead);
  expect(place()).not.toBe(early);
  await app.ctx.sync.flush();
  expect(remoteRecord(drive)!.bookPositionMs).toBe(ahead);
});

/** A listens to 20 % at 10:30 offline and pauses there; B's 80 % of 11:00 reaches Drive. It is 12:00. */
async function behindOffline(drive: FakeDrive, opts = {}) {
  const a = newDevice('A');
  setTime('10:00');
  const app = await boot(drive, a, opts);
  await open(app);
  await listen(app, 0.1);
  drive.offline = true;
  setTime('10:30');
  const old = await listen(app, 0.2);
  const newest = at(0.8);
  const theirs: ProgressRecord = { ...remoteRecord(drive)!, bookPositionMs: newest, partOffsetMs: newest, deviceId: 'dev-b', deviceName: 'B', updatedAt: '2026-12-21T11:00:00.000Z', listenedAt: '2026-12-21T11:00:00.000Z' };
  drive.writeAppData(FILE, JSON.stringify(theirs));
  setTime('12:00');
  return { a, app, old, newest };
}

it.each(['speed', 'finished'])('final review C1: %s changed on a book paused offline does not beat newer listening', async (what) => {
  const drive = new FakeDrive();
  const { app, old, newest } = await behindOffline(drive);
  if (what === 'speed') app.ctx.controller.setSpeed(1.5);
  else await app.ctx.services.markFinished(BOOK, true);
  drive.offline = false;
  window.dispatchEvent(new Event('online'));
  await vi.waitFor(() => {
    expect(place()).toBe(newest);
    expect(remoteRecord(drive)!.pendingConflict).toBeUndefined();
  });
  await app.ctx.sync.flush();
  expect(moved(app)).toMatchObject({ toMs: newest, deviceName: 'B', previous: { bookPositionMs: old } });
  expect(remoteRecord(drive)).toMatchObject({ bookPositionMs: newest, listenedAt: '2026-12-21T11:00:00.000Z' });

  setTime('13:00');
  const other = await boot(drive, newDevice('C'));
  await open(other);
  expect(place()).toBe(newest);
});

it('final review C1: with the setting off, the prompt then shows the true times', async () => {
  const drive = new FakeDrive();
  const { app, old, newest } = await behindOffline(drive, ASK);
  app.ctx.controller.setSpeed(1.5);
  setVisibility('hidden'); // saves the speed
  setVisibility('visible');
  drive.offline = false;
  window.dispatchEvent(new Event('online'));
  await vi.waitFor(() => expect(get(openResult)?.kind).toBe('conflict'));
  const q = get(openResult)!;
  if (q.kind !== 'conflict') throw new Error('expected a conflict');
  expect(q.entries.map((e) => [e.bookPositionMs, e.listenedAt])).toEqual([
    [newest, '2026-12-21T11:00:00.000Z'],
    [old, '2026-12-21T10:30:00.000Z'],
  ]);

  // The chosen place was chosen at 12:00; a new speed at 13:00 is not listening.
  await app.ctx.services.chooseConflict(q.entries[0]!);
  setTime('13:00');
  app.ctx.controller.setSpeed(2);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  expect(remoteRecord(drive)).toMatchObject({ bookPositionMs: newest, speed: 2, listenedAt: '2026-12-21T12:00:00.000Z' });
});

/** R21: a paused book in an open window. B moves the book in Drive to `f`, listened to at `time`. */
const theyMove = (drive: FakeDrive, f: number, time: string): number => {
  const pos = at(f);
  drive.writeAppData(FILE, JSON.stringify({ ...remoteRecord(drive)!, bookPositionMs: pos, partOffsetMs: pos, deviceId: 'dev-ipad', deviceName: 'iPad', listenedAt: `2026-12-21T${time}:00.000Z`, updatedAt: `2026-12-21T${time}:00.000Z` } satisfies ProgressRecord));
  return pos;
};
const reads = (drive: FakeDrive) => drive.requests.filter((r) => r.url.includes(`/files/${drive.appDataId(FILE)}?alt=media`)).length;

describe('a window left open on a paused book (final review, R21)', () => {
  afterEach(() => {
    resetAppContext();
    vi.useRealTimers();
  });

  /** B paused at 20 %, everything synced, timers faked. */
  async function leftOpen(opts = {}) {
    const drive = new FakeDrive();
    const app = await boot(drive, newDevice('PC'), { fakeTimers: true, ...opts });
    setTime('10:00');
    await open(app);
    const here = await listen(app, 0.2);
    setTime('12:00');
    return { drive, app, here };
  }
  const idle = async () => {
    for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  };

  it('follows within 60 s, without any event', async () => {
    const { drive, app, here } = await leftOpen();
    const there = theyMove(drive, 0.6, '11:00');
    await vi.advanceTimersByTimeAsync(59_000);
    expect(place()).toBe(here);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(place()).toBe(there));
    expect(moved(app)).toMatchObject({ toMs: there, deviceName: 'iPad', previous: { bookPositionMs: here } });
    expect(get(openResult)).toBeNull();
  });

  it.each(['focus', 'online'])('follows at once on %s', async (event) => {
    const { drive } = await leftOpen();
    const there = theyMove(drive, 0.6, '11:00');
    window.dispatchEvent(new Event(event));
    await vi.waitFor(() => expect(place()).toBe(there));
  });

  it('nothing new: each look is one read, no write, and Play stays enabled', async () => {
    const { drive } = await leftOpen();
    const before = { file: drive.appData(FILE), reads: reads(drive) };
    const gate: boolean[] = [];
    const stop = controllerState.subscribe((s) => gate.push(s!.awaitingDecision));
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(60_000);
      await idle();
    }
    stop();
    expect(reads(drive)).toBe(before.reads + 3);
    expect(drive.appData(FILE)).toEqual(before.file);
    expect(gate).not.toContain(true);
  });

  it.each([
    ['playing', (app: BootedApp) => app.player.emitState('playing')],
    ['hidden', () => setVisibility('hidden')],
    ['signed out', (app: BootedApp) => void vi.spyOn(app.ctx.auth, 'state').mockReturnValue('expired')],
    ['the setting is off', () => settings.update((s) => ({ ...s, followLastPosition: false }))],
    ['a prompt shows', () => openResult.set({ kind: 'other-device', local: null, remote: {} as ProgressRecord })],
    ['the app is gone', () => resetAppContext()],
  ])('does not look while %s', async (_what, arrange) => {
    const { drive, app } = await leftOpen();
    arrange(app);
    await idle();
    const look = vi.spyOn(app.ctx.sync, 'open');
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    await idle();
    expect(look).not.toHaveBeenCalled();
    openResult.set(null);
  });

  it('Play pressed during a look waits for it and starts at the newer place (R24)', async () => {
    const drive = new FakeDrive();
    const hold = holdDrive(drive);
    const app = await boot(drive, newDevice('PC'));
    setTime('10:00');
    await open(app);
    await listen(app, 0.2);
    const there = theyMove(drive, 0.6, '11:00');
    setTime('12:00');
    hold.nextRead();
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(hold.held()).toBe(true));
    app.player.calls.length = 0;
    const playing = app.ctx.controller.togglePlay();
    await idle();
    expect(app.player.calls).not.toContain('play');
    hold.release();
    await playing;
    expect(app.player.calls.indexOf('load')).toBeGreaterThanOrEqual(0);
    expect(app.player.calls.indexOf('load')).toBeLessThan(app.player.calls.indexOf('play'));
    expect(moved(app)).toMatchObject({ toMs: there, deviceName: 'iPad' });
    expect(Math.abs(place() - there)).toBeLessThanOrEqual(60_000); // the rewind after a pause
    expect(remoteRecord(drive)).toMatchObject({ bookPositionMs: there, listenedAt: '2026-12-21T11:00:00.000Z' });
  });

  it('Play on the lock screen after hours starts at the newer place (Plan 1.6 Task 0)', async () => {
    const drive = new FakeDrive();
    const app = await boot(drive, newDevice('PC'));
    setTime('10:00');
    await open(app);
    app.player.emitState('playing');
    const here = await listen(app, 0.2);
    app.player.emitState('paused');
    await idle();
    setVisibility('hidden');
    await idle();
    const there = theyMove(drive, 0.6, '11:00');
    const before = { file: drive.appData(FILE), reads: reads(drive) };
    setTime('14:00');
    app.player.calls.length = 0;
    app.player.handlers!.play();
    await vi.waitFor(() => expect(app.player.calls).toContain('play'));
    expect(reads(drive)).toBeGreaterThan(before.reads);
    expect(app.player.calls.indexOf('load')).toBeGreaterThanOrEqual(0);
    expect(app.player.calls.indexOf('load')).toBeLessThan(app.player.calls.indexOf('play'));
    expect(place()).toBe(there - 10_000); // the rewind after an hour
    expect(moved(app)).toMatchObject({ toMs: there, deviceName: 'iPad', previous: { bookPositionMs: here } });
    await idle();
    expect(drive.appData(FILE)).toEqual(before.file);
  });

  it('coming back to the window (visible and focus together) looks once', async () => {
    const { drive } = await leftOpen();
    const before = reads(drive);
    setVisibility('visible');
    window.dispatchEvent(new Event('focus'));
    await idle();
    expect(reads(drive)).toBe(before + 1);
  });
});

describe("a book marked finished offline, over another device's unseen place (R16)", () => {
  for (const follow of [true, false]) {
    it(`setting ${follow ? 'on: goes to the newest listening' : 'off: asks'}, and the mark stays`, async () => {
      const drive = new FakeDrive();
      const { b, early, ahead } = await aAhead(drive);
      const app = await boot(drive, b, follow ? {} : ASK);
      drive.offline = true;
      await app.ctx.services.markFinished(BOOK, true); // from the library: the book is not open
      drive.offline = false;
      await app.ctx.requestFlush();
      expect(remoteRecord(drive)).toMatchObject({ bookPositionMs: ahead, deviceName: expect.any(String), finished: true });
      const theirs = remoteRecord(drive)!.deviceId;
      expect(theirs).not.toBe(app.ctx.device.id);

      await open(app);
      if (follow) {
        expect(place()).toBe(ahead);
        expect(moved(app)?.previous!.bookPositionMs).toBe(early);
      } else {
        expect(get(openResult)).toMatchObject({
          kind: 'other-device',
          local: { bookPositionMs: early },
          remote: { bookPositionMs: ahead, deviceId: theirs },
        });
      }
      expect(remoteRecord(drive)).toMatchObject({ bookPositionMs: ahead, finished: true });
    });
  }
});

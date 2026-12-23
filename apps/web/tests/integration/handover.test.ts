// @vitest-environment jsdom
/**
 * Plan 3.1 Task 4: who keeps the place, through the real app: Bard leaves the
 * screen, comes back, is stopped or killed, and the native part is scripted.
 */
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { recheckOpenBook } from '../../src/app/lifecycle';
import type { ProgressRecord } from '../../src/core/sync/records';
import { createHandover } from '../../src/platform/capacitor/handover';
import type { KeyValueStore } from '../../src/platform/types';
import { controllerState, library, openResult, positionMove, progressByBook, resetAppContext, settings } from '../../src/ui/stores/app';
import { Kv } from '../core/player/placeDevices';
import { FakeNative, SharedPlayer } from '../fakes/fakeNative';
import { BOOK, bootDevice, remoteRecord, type Device } from './devices';
import { FakeDrive } from './fakeDrive';
import type { BootedApp, BootOptions } from './harness';

const MIN = 60_000;
const START = Date.parse('2026-12-23T10:00:00.000Z');
const NAME = `progress/${BOOK}.json`;
const OTHER = 'f-wok-file';

let drive: FakeDrive;
let phone: Phone;

/** The phone: its storage and native part outlive the page. */
class Phone {
  readonly kv = new Kv();
  readonly player = new SharedPlayer();
  readonly native: FakeNative;
  app!: BootedApp;
  /** Requests for a place, of this page only: `GET`, `PATCH`… */
  requests: string[] = [];
  offline = false;
  /** Requests that write a place wait for this. */
  slowWrites: Promise<void> | null = null;
  private alive = { yes: true };

  constructor(readonly follow = true) {
    this.native = new FakeNative(this.player, drive);
  }

  async boot(over: Partial<BootOptions> = {}): Promise<void> {
    const alive = (this.alive = { yes: true });
    const never = new Promise<never>(() => {});
    const { kv } = this;
    // What a page that was killed still tries reaches nothing.
    const while_ = <A extends unknown[], T>(fn: (...a: A) => Promise<T>) => (...a: A) => (alive.yes ? fn(...a) : never);
    const store = { get: while_(kv.get), set: while_(kv.set), del: while_(kv.del), keys: while_(kv.keys) } as KeyValueStore;
    const fetch = while_(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const id = drive.appDataId(NAME);
      const place = (id !== null && url.includes(`/${id}`)) || String(init?.body ?? '').includes(NAME);
      if (place) this.requests.push(method);
      if (this.offline) throw new TypeError('Failed to fetch');
      if (place && method !== 'GET' && this.slowWrites) await this.slowWrites;
      return drive.fetch(input, init);
    });
    const online = new Proxy(drive, { get: (d, k) => (k === 'fetch' ? fetch : typeof d[k as keyof FakeDrive] === 'function' ? (d[k as keyof FakeDrive] as () => void).bind(d) : d[k as keyof FakeDrive]) });
    this.app = await bootDevice(online, { kv: store, name: 'phone' } as unknown as Device, {
      player: this.player,
      settings: { followLastPosition: this.follow },
      platform: { usesServiceWorker: false, createHandover: (ctx) => createHandover({ ctx, native: this.native }) },
      ...over,
    });
    await rest();
  }
  /** Android ends the page; the service and what it plays go on. */
  kill(): void {
    this.alive.yes = false;
    resetAppContext();
    this.native.pageDied();
  }
  get ctx() {
    return this.app.ctx;
  }
  local = () => this.kv.map.get(`progress/${BOOK}`) as ProgressRecord;
  queued = () => this.kv.map.has(`syncq/${NAME}`);

  async open(id = BOOK) {
    const result = await this.ctx.openBook(get(library).books[id]!);
    await rest();
    return result;
  }
  /** Plays up to here on screen, and pauses. */
  async hear(min: number): Promise<void> {
    await this.ctx.controller.togglePlay();
    this.player.reach(min * MIN);
    this.player.pause();
    await rest();
  }
  async leave(): Promise<void> {
    this.native.leaveScreen();
    await rest();
  }
  async comeBack(): Promise<void> {
    this.native.showAgain();
    await rest();
  }
}

/** `ms` pass; the token store (IndexedDB) needs real turns of its own in between. */
async function wait(ms: number): Promise<void> {
  const steps = Math.min(40, Math.max(10, Math.ceil(ms / 500)));
  for (let i = 0; i < steps; i++) {
    await vi.advanceTimersByTimeAsync(Math.floor((ms * (i + 1)) / steps) - Math.floor((ms * i) / steps));
    for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve));
  }
}
/** Everything that needs no time to pass; the fake Drive answers at once. */
const rest = (): Promise<void> => wait(50);
const state = () => get(controllerState)!;
const minOf = (r: { partOffsetMs: number } | null | undefined): number => (r ? r.partOffsetMs / MIN : NaN);
const drivePlace = (): number => minOf(remoteRecord(drive));

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** The iPad listened on to here, just now. */
function ipad(min: number): void {
  const now = new Date().toISOString();
  const base = remoteRecord(drive)!;
  const { pendingConflict: _p, ...rest } = base;
  drive.writeAppData(NAME, JSON.stringify({ ...rest, partOffsetMs: min * MIN, bookPositionMs: min * MIN, listenedAt: now, updatedAt: now, deviceId: 'ipad', deviceName: 'iPad' }));
}

let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(START);
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  drive = new FakeDrive();
  phone = new Phone();
});
afterEach(() => {
  phone.kill();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  warned.mockRestore();
});

/** Paused at minute 10 on screen; Drive has it. */
async function started(follow = true): Promise<void> {
  phone = new Phone(follow);
  await phone.boot();
  await phone.open();
  await phone.hear(10);
  expect([drivePlace(), minOf(phone.local())]).toEqual([10, 10]);
}

describe('leaving the screen', () => {
  test('the last place is stored and sent, then handed over, then the native part may start', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    phone.player.reach(12 * MIN);
    phone.native.calls = [];
    await phone.leave();
    expect(drivePlace()).toBe(12);
    expect(phone.native.calls.slice(-2)).toEqual(['putHandoff', 'leave']);
    const { handoff } = phone.native;
    expect(handoff).toMatchObject({
      v: 1,
      device: { id: phone.ctx.device.id, name: phone.ctx.device.name },
      book: { id: BOOK, parts: [{ fileId: phone.player.loaded!.sources[0]!.fileId }] },
      base: drive.appData(NAME)!.version,
      unsent: false,
      question: false,
      speed: 1,
      sleep: null,
      settings: { skipBackMs: get(settings).skipBackMs, followLastPosition: true, resumeAfterCall: true, pauseOnUnplug: true },
    });
    expect(minOf(handoff!.record)).toBe(12);
    const { chapters, parts } = handoff!.book;
    expect(chapters.at(-1)!.endMs).toBe(parts.reduce((sum, p) => sum + p.durationMs, 0));
    // The sound went on all the while.
    expect(phone.player.state).toBe('playing');
  });

  test('from then on the web code neither saves nor sends, whatever happens to it', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    await phone.leave();
    phone.requests = [];
    const before = phone.local();
    const saves = vi.spyOn(phone.ctx.controller, 'saveIfChanged');
    const looks = vi.spyOn(phone.ctx.controller, 'recheck');
    for (let min = 13; min < 23; min++) {
      phone.native.hear(min * MIN);
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('pagehide'));
      document.dispatchEvent(new Event('visibilitychange'));
      void phone.ctx.requestFlush();
      await wait(MIN);
    }
    expect(phone.requests).toEqual([]);
    expect(phone.local()).toEqual(before);
    expect([saves.mock.calls, looks.mock.calls]).toEqual([[], []]); // the page's own events do nothing here
  });

  test('a look that starts only then, with following off, asks nobody', async () => {
    await started(false);
    await phone.leave();
    phone.requests = [];
    await recheckOpenBook(phone.ctx);
    expect(phone.requests).toEqual([]);
  });

  test('an upload that hangs: the hand-over waits 12 s, says it is unsent, and is done before 15 s', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    phone.player.reach(12 * MIN);
    phone.slowWrites = new Promise(() => {});
    const { version } = drive.appData(NAME)!;
    await phone.leave();
    await wait(11_000);
    expect(phone.native.ownsPlace).toBe(false);
    await wait(1_000);
    expect(phone.native.calls.at(-1)).toBe('leave');
    expect(phone.native.handoff).toMatchObject({ unsent: true, base: version });
    expect(minOf(phone.native.handoff!.record)).toBe(12);
  });

  test('Play, then the lock button at once: it still plays', async () => {
    await started();
    await wait(5 * MIN);
    phone.player.calls.length = 0;
    void phone.ctx.controller.togglePlay(); // looks in Drive first
    await phone.leave();
    await wait(6_000);
    expect(phone.player.state).toBe('playing');
    expect(phone.native.calls.at(-1)).toBe('leave');
  });

  test('a book that was still opening is the one handed over, and opens on return', async () => {
    await started();
    const opening = phone.open(OTHER);
    phone.native.leaveScreen();
    await opening;
    await rest();
    await wait(MIN);
    await phone.comeBack();
    await wait(3_000);
    expect(state()).toMatchObject({ bookId: OTHER, awaitingDecision: false });
    expect(minOf(phone.local())).toBe(10);
  });
});

describe('coming back', () => {
  test('takes the place before anything looks, sends or shows it; then flushes and looks', async () => {
    await started();
    await phone.leave();
    phone.native.play();
    phone.native.hear(40 * MIN);
    phone.native.stop();
    const gate = deferred();
    phone.native.waits.takeBack = gate.promise;
    phone.requests = [];
    phone.native.calls = [];
    phone.native.showAgain();
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    void phone.ctx.requestFlush();
    await wait(4_000);
    expect(phone.requests).toEqual([]);
    expect(minOf(phone.local())).toBe(10);
    gate.resolve();
    await rest();
    expect(phone.native.calls.slice(0, 2)).toEqual(['takeBack', 'returned']);
    expect(state()).toMatchObject({ bookMs: 40 * MIN, playing: false, awaitingDecision: false });
    expect([minOf(phone.local()), drivePlace(), phone.queued()]).toEqual([40, 40, false]);
    expect(phone.native.handoff).toMatchObject({ unsent: false, base: drive.appData(NAME)!.version });
    expect(phone.native.ownsPlace).toBe(false);
  });

  test('while it plays: the sound is not touched, and the place on screen is right', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    await phone.leave();
    phone.native.hear(40 * MIN);
    expect(phone.native.send()).toBe('write');
    phone.native.hear(41 * MIN);
    phone.player.calls.length = 0;
    await phone.comeBack();
    expect(phone.player.calls.filter((c) => /load|play|pause|seek/.test(c))).toEqual([]);
    expect(state()).toMatchObject({ bookMs: 41 * MIN, playing: true });
    expect(drivePlace()).toBe(41);
    phone.player.reach(42 * MIN);
    await wait(MIN);
    expect(drivePlace()).toBe(42);
  });

  test('an iPad place that came meanwhile: Bard goes there, and Undo has the native place', async () => {
    await started();
    await phone.leave();
    phone.native.play();
    phone.native.hear(40 * MIN);
    phone.native.stop();
    await wait(MIN);
    ipad(90);
    await phone.comeBack();
    expect(state().bookMs).toBe(90 * MIN);
    expect(get(positionMove)).toMatchObject({ deviceName: 'iPad', previous: { partOffsetMs: 40 * MIN } });
  });

  test('following off: it asks, with the native place among the two', async () => {
    await started(false);
    await phone.leave();
    phone.native.play();
    phone.native.hear(40 * MIN);
    phone.native.stop();
    await wait(MIN);
    ipad(90);
    await phone.comeBack();
    const question = JSON.stringify(get(openResult));
    expect(question).toContain(String(40 * MIN));
    expect(question).toContain(String(90 * MIN));
    // The question is handed over as one: natively nothing may be sent.
    await phone.leave();
    expect(phone.native.handoff!.question).toBe(true);
  });

  test('another book opened right after: it opens once the place is back, and that place is kept', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    await phone.leave();
    phone.native.hear(40 * MIN);
    const gate = deferred();
    phone.native.waits.takeBack = gate.promise;
    phone.native.showAgain();
    const opening = phone.open(OTHER);
    await rest();
    expect(state().bookId).toBe(BOOK);
    gate.resolve();
    await rest();
    expect((await opening).kind).toBe('none');
    expect(state()).toMatchObject({ bookId: OTHER, playing: false });
    expect([minOf(phone.local()), drivePlace()]).toEqual([40, 40]);
    expect(phone.native.handoff!.book.id).toBe(OTHER);
  });

  test('a tap on Play while the place is on its way plays from the native place', async () => {
    await started();
    await phone.leave();
    phone.native.play();
    phone.native.hear(40 * MIN);
    phone.native.stop();
    const gate = deferred();
    phone.native.waits.takeBack = gate.promise;
    phone.native.showAgain();
    void phone.ctx.controller.togglePlay();
    await rest();
    expect(phone.player.state).toBe('paused');
    gate.resolve();
    await wait(100);
    expect([phone.player.state, state().bookMs]).toEqual(['playing', 40 * MIN]);
  });

  test('the native player was closed: the book opens again, at the place that came back', async () => {
    await started();
    await phone.leave();
    phone.native.play();
    phone.native.hear(40 * MIN);
    phone.native.stop();
    phone.player.loaded = null;
    await phone.comeBack();
    expect(phone.player.loaded).toMatchObject({ offsetMs: 40 * MIN });
    expect(state()).toMatchObject({ bookMs: 40 * MIN, awaitingDecision: false });
  });
});

describe('a move made natively', () => {
  /** Natively, Play went from minute 40 to the iPad's 90, which was heard on to 91. */
  async function moved(): Promise<void> {
    await started();
    await phone.leave();
    phone.native.play();
    phone.native.hear(40 * MIN);
    phone.native.stop();
    const from = phone.native.kept!;
    await wait(2 * MIN);
    ipad(90);
    phone.native.known = { record: remoteRecord(drive)!, version: drive.appData(NAME)!.version };
    phone.native.kept = null;
    phone.native.moved = { from, toMs: 90 * MIN, deviceName: 'iPad' };
    await wait(1_000);
    phone.native.play();
    phone.native.hear(91 * MIN);
    phone.native.stop();
  }

  test('shows the bar, and Undo goes to the place that was left', async () => {
    await moved();
    await phone.comeBack();
    expect(get(positionMove)).toMatchObject({ toMs: 90 * MIN, deviceName: 'iPad', previous: { partOffsetMs: 40 * MIN } });
    await phone.ctx.services.undoMove();
    await rest();
    expect([state().bookMs, drivePlace(), get(positionMove)]).toEqual([40 * MIN, 40, null]);
    // It is answered: it does not come again.
    phone.kill();
    await phone.boot();
    expect(get(positionMove)).toBeNull();
  });

  test('Bard is killed right after the native part dropped its copy: the bar is there next time', async () => {
    await moved();
    await phone.comeBack();
    expect(phone.native.moved).toBeNull();
    phone.kill();
    phone.player.loaded = null; // and the service too
    await phone.boot();
    await phone.open();
    expect(get(positionMove)).toMatchObject({ previous: { partOffsetMs: 40 * MIN } });
  });

  test('it is stored first of all: the engine takes the place back only then', async () => {
    await moved();
    const taken = vi.spyOn(phone.ctx.sync, 'takeBack').mockReturnValue(new Promise(() => {}));
    await phone.comeBack();
    expect(taken).toHaveBeenCalled();
    expect(phone.kv.map.get(`moved/${BOOK}`)).toMatchObject({ previous: { partOffsetMs: 40 * MIN } });
    expect(phone.native.moved).not.toBeNull();
  });

  test('of a book that is not the open one: stored all the same, and shown when that opens', async () => {
    await moved();
    phone.kill();
    phone.player.loaded = null;
    phone.native.onScreenNow = true;
    await phone.boot();
    expect(get(controllerState)?.bookId ?? null).toBeNull();
    expect(phone.native.moved).toBeNull();
    await phone.open();
    expect(get(positionMove)).toMatchObject({ previous: { partOffsetMs: 40 * MIN } });
  });

  test('closed by the user: gone for good', async () => {
    await moved();
    await phone.comeBack();
    phone.ctx.services.dismissMove();
    await rest();
    expect(phone.kv.map.has(`moved/${BOOK}`)).toBe(false);
  });
});

describe('a start', () => {
  test('with a session that plays: no interruption, the right place, nothing sent before it is taken', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    await phone.leave();
    phone.kill();
    phone.native.hear(40 * MIN);
    phone.player.calls.length = 0;
    phone.requests = [];
    const gate = deferred();
    phone.native.waits.takeBack = gate.promise;
    phone.native.onScreenNow = true;
    const booting = phone.boot({ awaitNetwork: false });
    await wait(1_000);
    expect(phone.requests).toEqual([]);
    expect(get(progressByBook)).toEqual({});
    gate.resolve();
    await rest();
    await booting;
    await rest();
    expect(phone.player.calls.filter((c) => /load|play|pause|seek/.test(c))).toEqual([]);
    expect(state()).toMatchObject({ bookId: BOOK, bookMs: 40 * MIN, playing: true });
    expect(minOf(get(progressByBook)[BOOK])).toBe(40);
    expect(drivePlace()).toBe(40);
  });

  test('killed after the place was given and before the native part heard so: applied once', async () => {
    await started();
    await phone.leave();
    phone.native.play();
    phone.native.hear(40 * MIN);
    phone.native.stop();
    phone.native.waits.returned = new Promise(() => {});
    await phone.comeBack();
    expect(minOf(phone.local())).toBe(40);
    const stored = phone.local();
    phone.kill();
    delete phone.native.waits.returned;
    phone.native.onScreenNow = true;
    await wait(MIN);
    await phone.boot();
    expect(phone.local().listenedAt).toBe(stored.listenedAt);
    expect([state().bookMs, drivePlace(), phone.native.kept]).toEqual([40 * MIN, 40, null]);
  });

  test('on a first start there is nothing to take, and Bard works', async () => {
    await phone.boot();
    expect(phone.native.calls).toEqual(['takeBack', 'returned']);
    expect((await phone.open()).kind).toBe('none');
    expect(phone.native.handoff).toMatchObject({ record: null, base: null, question: false });
  });

  test('it plays a book the library no longer has: the sound stops, and its place is stored', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    await phone.leave();
    phone.kill();
    phone.native.hear(40 * MIN);
    for (const key of [...phone.kv.map.keys()]) if (/tree|library-index/.test(key)) phone.kv.map.delete(key);
    phone.native.onScreenNow = true;
    await phone.boot();
    await wait(3_000);
    expect(phone.player.state).toBe('paused');
    expect([minOf(phone.local()), drivePlace()]).toEqual([40, 40]);
    expect(phone.native.ownsPlace).toBe(false);
  });
});

describe('something fails on the way back', () => {
  async function awayAt40(): Promise<void> {
    await started();
    await phone.leave();
    phone.native.play();
    phone.native.hear(40 * MIN);
    phone.native.stop();
    phone.requests = [];
  }

  test('the native part does not answer at first: Bard tries again; opening waits, then fails, then works', async () => {
    await awayAt40();
    phone.native.fails.takeBack = 2;
    await phone.comeBack();
    const first = phone.ctx.openBook(get(library).books[OTHER]!).then(
      () => 'opened',
      () => 'failed',
    );
    await wait(2_100);
    expect(await first).toBe('failed');
    expect([phone.requests, minOf(phone.local())]).toEqual([[], 10]);
    await wait(2_100);
    expect([state().bookMs, drivePlace()]).toEqual([40 * MIN, 40]);
    expect((await phone.open(OTHER)).kind).toBe('none');
  });

  test('storing fails: the native part keeps its data, nothing is sent, and it is tried again', async () => {
    await awayAt40();
    const broken = vi.spyOn(phone.ctx.sync, 'takeBack').mockRejectedValueOnce(new Error('disk full'));
    await phone.comeBack();
    expect(phone.native.calls.at(-1)).toBe('takeBack');
    expect([phone.native.kept && minOf(phone.native.kept), phone.requests]).toEqual([40, []]);
    broken.mockRestore();
    await wait(2_100);
    await rest();
    expect([phone.native.kept, state().bookMs, drivePlace()]).toEqual([null, 40 * MIN, 40]);
  });

  test('the native part does not hear that it was taken: the book can be used, nothing is sent until it does', async () => {
    await awayAt40();
    phone.native.fails.returned = 3;
    await phone.comeBack();
    await phone.ctx.controller.togglePlay();
    phone.player.reach(44 * MIN);
    phone.player.pause();
    await rest();
    expect([state().bookMs, minOf(phone.local())]).toEqual([44 * MIN, 44]);
    expect(phone.requests.filter((m) => m !== 'GET')).toEqual([]);
    await wait(7_000);
    expect(drivePlace()).toBe(44);
  });
});

test('a tap on Play is not lost when the first try fails', async () => {
  await started();
  await phone.leave();
  phone.native.play();
  phone.native.hear(40 * MIN);
  phone.native.stop();
  phone.native.fails.takeBack = 1;
  await phone.comeBack();
  void phone.ctx.controller.togglePlay();
  await rest();
  expect([state().playing, phone.player.state]).toEqual([true, 'paused']);
  await wait(2_200);
  await rest();
  expect([phone.player.state, state().bookMs]).toEqual(['playing', 40 * MIN]);
});

test('the native part never got the book that was opened last: what was heard of it is not lost', async () => {
  await started();
  phone.native.fails.putHandoff = 99;
  await phone.open(OTHER);
  await phone.ctx.controller.togglePlay();
  await phone.leave();
  await wait(MIN);
  expect(phone.native.handoff!.book.id).toBe(BOOK);
  phone.native.hear(30 * MIN);
  phone.native.fails.putHandoff = 0;
  phone.player.calls.length = 0;
  await phone.comeBack();
  expect(phone.player.calls.filter((c) => /load|play|pause|seek/.test(c))).toEqual([]);
  expect(state()).toMatchObject({ bookId: OTHER, bookMs: 30 * MIN, playing: true });
  expect(minOf(phone.kv.map.get(`progress/${OTHER}`) as ProgressRecord)).toBe(30);
  expect(minOf(phone.local())).toBe(10);
});

test('the native part starts anew while Bard is on screen: the place is taken again', async () => {
  await started();
  phone.native.restart();
  await wait(61_000); // the look of every minute asks who owns the place
  await rest();
  expect(phone.player.loaded).toMatchObject({ offsetMs: 10 * MIN });
  expect([phone.native.ownsPlace, state().bookMs, state().awaitingDecision]).toEqual([false, 10 * MIN, false]);
  await phone.hear(11);
  expect(drivePlace()).toBe(11);
});

describe('off and on again', () => {
  test('ten times in a row, playing: the place and the sound go on, and one side owns it in the end', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    phone.player.calls.length = 0;
    for (let i = 1; i <= 10; i++) {
      phone.native.leaveScreen();
      await wait(i % 3);
      phone.native.hear((10 + i) * MIN);
      phone.native.showAgain();
      await wait(i % 2);
    }
    await rest();
    await wait(3_000);
    expect(phone.player.calls.filter((c) => /load|play|pause|seek/.test(c))).toEqual([]);
    expect(state()).toMatchObject({ playing: true, bookMs: 20 * MIN, awaitingDecision: false });
    phone.player.reach(21 * MIN);
    await wait(20_000);
    expect([drivePlace(), phone.native.ownsPlace, phone.native.handoff!.question]).toEqual([21, false, false]);
  });

  test.each<[string, (gate: Promise<void>) => void, number]>([
    ['during the last upload', (gate) => void (phone.slowWrites = gate), 2_000],
    ['before leave() is answered', (gate) => void (phone.native.waits.leave = gate), 500],
    ['before the last hand-off is answered', (gate) => void (phone.native.waits.putHandoff = gate), 500],
  ])('back %s: the place is taken again', async (_when, block, after) => {
    await started();
    await phone.ctx.controller.togglePlay();
    phone.player.reach(12 * MIN);
    const gate = deferred();
    block(gate.promise);
    await phone.leave();
    await wait(after);
    phone.native.hear(13 * MIN);
    await phone.comeBack();
    expect(state()).toMatchObject({ bookMs: 13 * MIN, playing: true });
    gate.resolve();
    phone.slowWrites = null;
    await wait(3_000);
    phone.player.reach(14 * MIN);
    await wait(21_000);
    expect([drivePlace(), phone.native.ownsPlace, minOf(phone.native.handoff!.record)]).toEqual([14, false, 14]);
  });

  test('gone again while the place is on its way: it stays native, and what is heard then counts too', async () => {
    await started();
    await phone.leave();
    phone.native.play();
    phone.native.hear(40 * MIN);
    const gate = deferred();
    phone.native.waits.takeBack = gate.promise;
    phone.requests = [];
    await phone.comeBack();
    await phone.leave();
    gate.resolve();
    delete phone.native.waits.takeBack;
    await rest();
    expect([phone.native.ownsPlace, phone.requests, minOf(phone.native.kept)]).toEqual([true, [], 40]);
    phone.native.hear(50 * MIN);
    phone.native.stop();
    await phone.comeBack();
    expect([state().bookMs, drivePlace()]).toEqual([50 * MIN, 50]);
  });

  test('sound that goes on while the place is being stored counts too', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    await phone.leave();
    phone.native.hear(40 * MIN);
    const gate = deferred();
    const { sync } = phone.ctx;
    const takeBack = sync.takeBack.bind(sync);
    vi.spyOn(sync, 'takeBack').mockImplementation(async (place) => {
      await gate.promise;
      return takeBack(place);
    });
    await phone.comeBack();
    phone.player.reach(41 * MIN);
    phone.player.pause();
    gate.resolve();
    await rest();
    expect(state()).toMatchObject({ bookMs: 41 * MIN, playing: false });
    expect([minOf(phone.local()), drivePlace()]).toEqual([41, 41]);
  });

  test('gone and back while the place is on its way: the first answer is out of date', async () => {
    await started();
    await phone.leave();
    phone.native.play();
    phone.native.hear(40 * MIN);
    const gate = deferred();
    phone.native.waits.takeBack = gate.promise;
    await phone.comeBack();
    phone.native.leaveScreen();
    phone.native.hear(41 * MIN);
    phone.native.showAgain();
    gate.resolve();
    await rest();
    await rest();
    expect([state().bookMs, state().playing, drivePlace()]).toEqual([41 * MIN, true, 41]);
  });
});

describe('Android stops the web code, and the native part takes over without a word', () => {
  /** Frozen while playing at minute 12; natively it goes on to 40, which is sent, then 41. */
  async function frozen(): Promise<ProgressRecord> {
    await started();
    await phone.ctx.controller.togglePlay();
    phone.player.reach(12 * MIN);
    phone.native.freeze();
    phone.native.leaveScreen();
    vi.setSystemTime(Date.now() + 16_000); // no timer runs
    phone.native.hear(40 * MIN);
    expect(phone.native.send()).toBe('write');
    vi.setSystemTime(Date.now() + 10 * MIN);
    phone.native.hear(41 * MIN);
    phone.requests = [];
    return phone.local();
  }

  test('the timers run first when it wakes: nothing is saved, sent or paused', async () => {
    const before = await frozen();
    phone.player.calls.length = 0;
    await wait(2 * MIN); // the save, the look and the refresh are due; the event is still waiting
    phone.native.thaw();
    phone.player.reach(42 * MIN);
    await wait(MIN);
    expect(phone.local()).toEqual(before);
    expect(phone.requests).toEqual([]);
    expect(phone.player.calls.filter((c) => /load|play|pause|seek/.test(c))).toEqual([]);
    expect(phone.native.handoff!.record!.partOffsetMs).toBe(10 * MIN);
  });

  test('the event runs first when it wakes: the same', async () => {
    const before = await frozen();
    const handoffs = phone.native.handoffs.length;
    phone.native.thaw();
    phone.player.reach(42 * MIN); // was waiting behind the event
    await wait(2 * MIN);
    expect(phone.local()).toEqual(before);
    expect(phone.requests).toEqual([]);
    expect(phone.native.handoffs.length).toBe(handoffs);
    expect(phone.native.calls.at(-1)).not.toBe('leave');
    expect(phone.native.ignored).toBe(0);
  });

  test('and coming back brings the native place', async () => {
    await frozen();
    await wait(MIN);
    phone.native.thaw();
    await rest();
    await phone.comeBack();
    await wait(3_000);
    expect([state().bookMs, state().playing, drivePlace()]).toEqual([41 * MIN, true, 41]);
  });
});

describe('the hand-off is always fresh', () => {
  const last = () => phone.native.handoffs.at(-1)!;

  test('after opening, a save, an upload, speed, sleep timer and settings', async () => {
    await started();
    expect(last()).toMatchObject({ unsent: false, base: drive.appData(NAME)!.version });
    expect(minOf(last().record)).toBe(10);
    phone.ctx.controller.setSpeed(1.5);
    await rest();
    expect(last().speed).toBe(1.5);
    phone.ctx.controller.setSleepTimer({ kind: 'minutes', minutes: 30 });
    await rest();
    expect(last().sleep).toEqual({ kind: 'minutes', endsAtMs: Date.now() - 50 + 30 * MIN });
    settings.update((s) => ({ ...s, skipBackMs: 45_000 }));
    await rest();
    expect(last().settings.skipBackMs).toBe(45_000);
    phone.offline = true;
    await phone.hear(11);
    expect(last()).toMatchObject({ unsent: true });
    expect(minOf(last().record)).toBe(11);
  });

  test('playing does not send one for every position', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    await rest();
    const before = phone.native.handoffs.length;
    for (let i = 0; i < 40; i++) {
      phone.player.reach(10 * MIN + i * 250);
      await wait(250);
    }
    expect(phone.native.handoffs.length).toBe(before);
  });

  test('two quick changes arrive in order, though the first takes long', async () => {
    await started();
    const gate = deferred();
    phone.native.waits.putHandoff = gate.promise;
    phone.ctx.controller.setSpeed(1.5);
    await rest();
    delete phone.native.waits.putHandoff;
    phone.ctx.controller.setSpeed(2);
    await rest();
    gate.resolve();
    await rest();
    expect(phone.native.handoffs.slice(-2).map((h) => h.speed)).toEqual([1.5, 2]);
    expect(phone.native.handoff!.speed).toBe(2);
  });

  test('one that fails is reported, without details, and sent again', async () => {
    await started();
    phone.native.fails.putHandoff = 1;
    phone.ctx.controller.setSpeed(1.5);
    await rest();
    expect(phone.native.handoff!.speed).toBe(1);
    expect(warned).toHaveBeenCalledWith('bard handover: a hand-off failed, trying again');
    await wait(2_000);
    expect(phone.native.handoff!.speed).toBe(1.5);
  });

  test('the last one fails for good: the native part is not told to start early', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    phone.player.reach(12 * MIN);
    phone.native.fails.putHandoff = 99;
    phone.native.calls = [];
    await phone.leave();
    await wait(14_500);
    expect(phone.native.calls).not.toContain('leave');
    phone.native.hear(13 * MIN);
    await wait(1_000);
    phone.native.fails.putHandoff = 0;
    await phone.comeBack();
    expect([state().bookMs, drivePlace()]).toEqual([13 * MIN, 13]);
  });

  test('a question on screen that no record knows of counts too', async () => {
    await started(false);
    await phone.open(OTHER);
    ipad(90);
    await wait(MIN);
    await phone.open(BOOK);
    expect(get(openResult)).not.toBeNull();
    expect((await phone.ctx.sync.handOver(BOOK)).question).toBe(false);
    await phone.leave();
    expect(phone.native.handoff).toMatchObject({ book: { id: BOOK }, question: true });
  });

  test('an answer that Drive does not have yet counts as a question', async () => {
    await started(false);
    ipad(90);
    await wait(MIN);
    window.dispatchEvent(new Event('online')); // looks only when following
    await phone.leave();
    await phone.comeBack();
    const question = get(openResult)!;
    if (question.kind !== 'other-device') throw new Error(question.kind);
    phone.offline = true;
    const { controller } = phone.ctx;
    await controller.choose(question.local!, controller.decisionToken()!);
    await phone.leave();
    await wait(13_000);
    expect(phone.native.handoff).toMatchObject({ question: true, unsent: true });
    phone.native.play();
    phone.native.hear(15 * MIN);
    phone.native.stop();
    expect(phone.native.send()).toBe('keep');
    expect(drivePlace()).toBe(90);
  });
});

test('a mark or a forget from the library waits for the place', async () => {
  await started();
  await phone.leave();
  phone.native.play();
  phone.native.hear(40 * MIN);
  phone.native.stop();
  const gate = deferred();
  phone.native.waits.takeBack = gate.promise;
  phone.native.showAgain();
  phone.requests = [];
  const marked = phone.ctx.services.markFinished(BOOK, true);
  await rest();
  expect(phone.requests).toEqual([]);
  gate.resolve();
  await rest();
  await marked;
  await rest();
  expect(remoteRecord(drive)).toMatchObject({ partOffsetMs: 40 * MIN, finished: true });
});

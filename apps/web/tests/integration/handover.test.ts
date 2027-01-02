// @vitest-environment jsdom
/**
 * Plan 3.1 Task 4: who keeps the place, through the real app: Bard leaves the
 * screen, comes back, is stopped or killed, and the native part is scripted.
 */
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { recheckOpenBook } from '../../src/app/lifecycle';
import type { ProgressRecord } from '../../src/core/sync/records';
import type { Handoff } from '../../src/platform/capacitor/bridge';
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
  /** Requests that read wait for this. */
  slowReads: Promise<void> | null = null;
  /** Reading local storage waits for this. */
  slowStore: Promise<void> | null = null;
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
    // Nor does an answer that comes after its end.
    const within = async (answer: Promise<unknown>) => (await answer, alive.yes ? answer : never);
    const ofPage = new Proxy(this.native, {
      get: (n, k) => {
        const value: unknown = Reflect.get(n, k, n);
        return typeof value !== 'function' ? value : String(k).startsWith('on') ? value.bind(n) : while_(async (...a) => within((value as (...a: unknown[]) => Promise<unknown>).apply(n, a)));
      },
    });
    const store = { get: while_(async <T>(k: string) => (await this.slowStore, kv.get<T>(k))), set: while_(kv.set), del: while_(kv.del), keys: while_(kv.keys) } as KeyValueStore;
    const fetch = while_(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const id = drive.appDataId(NAME);
      const place = (id !== null && url.includes(`/${id}`)) || String(init?.body ?? '').includes(NAME);
      if (place) this.requests.push(method);
      if (this.offline) throw new TypeError('Failed to fetch');
      if (method === 'GET' && this.slowReads) await this.slowReads;
      if (place && method !== 'GET' && this.slowWrites) await this.slowWrites;
      return drive.fetch(input, init);
    });
    const online = new Proxy(drive, { get: (d, k) => (k === 'fetch' ? fetch : typeof d[k as keyof FakeDrive] === 'function' ? (d[k as keyof FakeDrive] as () => void).bind(d) : d[k as keyof FakeDrive]) });
    this.app = await bootDevice(online, { kv: store, name: 'phone' } as unknown as Device, {
      player: this.player,
      settings: { followLastPosition: this.follow },
      platform: { usesServiceWorker: false, createHandover: (ctx) => createHandover({ ctx, native: ofPage }) },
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
  const { trespasses } = phone.native;
  phone.kill();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  warned.mockRestore();
  expect(trespasses).toEqual([]); // whatever happened, no command to a player that was not Bard's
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
    phone.native.known = { record: remoteRecord(drive)!, version: drive.appData(NAME)!.version, heard: false };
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
    expect(phone.kv.map.get(`moved/${BOOK}`)).toMatchObject({ move: { previous: { partOffsetMs: 40 * MIN } } });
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

// ------------------------------------------------------------ fix round 1

const never = new Promise<never>(() => {});
const otherDevice = () => {
  const question = get(openResult);
  if (question?.kind !== 'other-device') throw new Error(String(question?.kind));
  return question;
};

/** Each way the user can choose a place: minute 10 or 90 is the one they tap. */
const TAPS: Array<[string, { chosen: number; left: number; /** Drive is asked before the player goes there. */ waits?: true; before: () => Promise<void>; tap: () => Promise<void> }]> = [
  [
    'Undo',
    {
      chosen: 10,
      left: 90,
      waits: true,
      before: async () => {
        await started();
        await wait(MIN);
        ipad(90);
        await phone.ctx.controller.recheck();
        await rest();
        expect(get(positionMove)).toMatchObject({ previous: { partOffsetMs: 10 * MIN } });
      },
      tap: () => phone.ctx.services.undoMove(),
    },
  ],
  [
    'a place of a conflict',
    {
      chosen: 90,
      left: 10,
      waits: true,
      before: async () => {
        await started(false);
        await wait(MIN);
        const mine = remoteRecord(drive)!;
        ipad(90);
        const { bookPositionMs, partFileId, partOffsetMs, deviceId, deviceName, listenedAt } = mine;
        const pendingConflict = [{ bookPositionMs, partFileId, partOffsetMs, deviceId, deviceName, listenedAt: listenedAt! }];
        drive.writeAppData(NAME, JSON.stringify({ ...remoteRecord(drive), pendingConflict }));
        await recheckOpenBook(phone.ctx);
        await rest();
      },
      tap: () => {
        const question = get(openResult);
        if (question?.kind !== 'conflict') throw new Error(String(question?.kind));
        return phone.ctx.services.chooseConflict(question.entries.find((e) => e.deviceId === 'ipad')!);
      },
    },
  ],
  [
    '"Stay here"',
    {
      chosen: 10,
      left: 10,
      before: asked,
      tap: () => phone.ctx.controller.choose({ ...otherDevice().local!, record: otherDevice().local! }, phone.ctx.controller.decisionToken()!),
    },
  ],
  [
    '"Resume there"',
    {
      chosen: 90,
      left: 10,
      before: asked,
      tap: () => phone.ctx.controller.choose({ ...otherDevice().remote, record: otherDevice().remote }, phone.ctx.controller.decisionToken()!),
    },
  ],
];
async function asked(): Promise<void> {
  await started(false);
  await wait(MIN);
  ipad(90);
  await recheckOpenBook(phone.ctx);
  await rest();
  otherDevice();
}

describe.each(TAPS)('%s is still under way when Bard leaves the screen', (_what, { chosen, left, waits, before, tap }) => {
  /** Drive and the phone's storage hang from the tap on; `free` lets the storage go. */
  async function tapped(): Promise<() => void> {
    await before();
    const store = deferred();
    phone.slowReads = never;
    phone.slowStore = store.promise;
    void phone.ctx.sync.standing(BOOK); // whatever is stored next has to wait
    void tap().catch(() => {});
    return () => {
      store.resolve();
      phone.slowStore = null;
    };
  }

  test('what is heard natively meanwhile stays, though the read times out later', async () => {
    const free = await tapped();
    await wait(500);
    free();
    phone.native.leaveScreen();
    await wait(13_500);
    phone.native.play();
    phone.native.hear(100 * MIN);
    phone.native.stop();
    await wait(MIN);
    phone.slowReads = null;
    await phone.comeBack();
    await wait(3_000);
    await rest();
    expect([minOf(phone.local()), state().bookMs / MIN, drivePlace()]).toEqual([100, 100, 100]);
  });

  test('the same when the web code is stopped right after the tap', async () => {
    const free = await tapped();
    phone.native.freeze({ answers: true });
    phone.native.leaveScreen();
    vi.setSystemTime(Date.now() + 16_000);
    phone.native.play();
    phone.native.hear(100 * MIN);
    phone.native.stop();
    vi.setSystemTime(Date.now() + 30 * MIN);
    free();
    await wait(20_000);
    phone.native.thaw();
    await wait(1_000);
    phone.slowReads = null;
    await phone.comeBack();
    await wait(3_000);
    await rest();
    // With following off, two places that nobody chose between are asked about: both are there.
    const question = get(openResult);
    if (question?.kind === 'conflict') {
      expect(question.entries.map(minOf)).toContain(100);
      await phone.ctx.services.chooseConflict(question.entries.find((e) => minOf(e) === 100)!);
      await rest();
    }
    expect([minOf(phone.local()), state().bookMs / MIN, drivePlace()]).toEqual([100, 100, 100]);
  });

  test('the native part starts at the place that was chosen', async () => {
    const free = await tapped();
    free();
    await phone.leave();
    await wait(13_500);
    // Stored and loaded at once, there is nowhere to go to.
    if (waits) expect(phone.native.handoff!.goTo).toMatchObject({ partOffsetMs: chosen * MIN });
    phone.native.play();
    expect(minOf({ partOffsetMs: phone.player.loaded!.offsetMs })).toBe(chosen);
    phone.native.hear((chosen + 5) * MIN);
    phone.native.stop();
    phone.slowReads = null;
    await phone.comeBack();
    await wait(3_000);
    await rest();
    expect([state().bookMs / MIN, minOf(phone.local()), drivePlace()]).toEqual([chosen + 5, chosen + 5, chosen + 5]);
    expect(get(positionMove)).toBeNull();
  });

  test('nothing was played natively: Bard is at the place that was chosen', async () => {
    const free = await tapped();
    free();
    await phone.leave();
    await wait(13_500);
    phone.slowReads = null;
    await phone.comeBack();
    await wait(3_000);
    await rest();
    expect([state().bookMs / MIN, state().awaitingDecision]).toEqual([chosen, false]);
    expect(minOf(phone.local())).toBe(chosen);
    expect(get(positionMove)).toBeNull();
  });

  test.each([false, true])('the native part went there and had no sound, started anew: %s: the choice stays, and is not listening', async (anew) => {
    const free = await tapped();
    free();
    await phone.leave();
    await wait(13_500);
    phone.native.play();
    phone.player.emitState('paused'); // no connection, say
    if (anew) {
      phone.native.restart();
      phone.native.play();
      expect(minOf({ partOffsetMs: phone.player.loaded!.offsetMs })).toBe(chosen);
      phone.player.emitState('paused');
    }
    phone.native.send();
    expect([phone.native.kept, phone.native.known?.heard ?? false]).toEqual([null, false]);
    phone.slowReads = null;
    await phone.comeBack();
    await wait(3_000);
    await rest();
    expect([state().bookMs / MIN, state().awaitingDecision]).toEqual([chosen, false]);
    expect(minOf(phone.local())).toBe(chosen);
    expect(get(positionMove)).toBeNull();
  });

  test('the native part never heard of it, and plays on from the old place: Undo has the chosen one, also after a restart', async () => {
    if (!waits) return;
    await before();
    phone.native.fails.putHandoff = 99;
    phone.slowReads = never;
    void tap().catch(() => {});
    await phone.leave();
    await wait(16_000);
    phone.native.play();
    phone.native.hear((left + 30) * MIN);
    phone.native.stop();
    phone.native.fails.putHandoff = 0;
    phone.slowReads = null;
    expect(phone.kv.map.get(`moved/${BOOK}`)).toBeDefined();
    phone.kill();
    phone.player.loaded = null;
    phone.native.onScreenNow = true;
    await phone.boot();
    await phone.open();
    await rest();
    const question = get(openResult);
    if (question?.kind === 'conflict') {
      // Following is off: it asks, and both places are there.
      expect(question.entries.map(minOf)).toEqual(expect.arrayContaining([chosen, left + 30]));
      return;
    }
    expect(state().bookMs / MIN).toBe(left + 30);
    expect(get(positionMove)).toMatchObject({ previous: { partOffsetMs: chosen * MIN } });
    await phone.ctx.services.undoMove();
    await rest();
    expect([state().bookMs / MIN, drivePlace()]).toEqual([chosen, chosen]);
  });
});

test.each([0, 4])('an Undo that was handed over needs no bar after a restart (%i tries failed first)', async (failed) => {
  const [, { before, tap }] = TAPS[0]!;
  await before();
  phone.native.fails.putHandoff = failed;
  phone.slowReads = never;
  void tap().catch(() => {});
  await rest();
  expect(phone.kv.map.has(`moved/${BOOK}`)).toBe(true); // it goes only once the player is there
  await phone.leave();
  await wait(13_500);
  phone.native.play();
  phone.native.hear(30 * MIN);
  phone.native.stop();
  phone.slowReads = null;
  phone.kill();
  phone.native.onScreenNow = true;
  await phone.boot();
  await rest();
  expect([state().bookMs / MIN, get(positionMove)]).toEqual([30, null]);
  expect(phone.kv.map.has(`moved/${BOOK}`)).toBe(false);
});

test('without anything under way there is no place to go to first', async () => {
  await started();
  await phone.ctx.controller.togglePlay();
  phone.player.reach(10 * MIN + 14_000); // the record is behind
  await phone.leave();
  expect(phone.native.handoffs.every((h) => h.goTo === null)).toBe(true);
});

describe('the native part does not say who owns the place', () => {
  /** How long the answers take. */
  const SILENT: Array<[string, () => void]> = [
    ['never answers', () => void (phone.native.waits.mayWrite = never)],
    ['answers when the web code wakes', () => phone.native.freeze({ answers: true })],
  ];

  test.each(SILENT)('%s: a look that ends late loads nothing and sets no speed', async (_how, silent) => {
    await started();
    await wait(MIN);
    ipad(90);
    drive.writeAppData(NAME, JSON.stringify({ ...remoteRecord(drive), speed: 1.7 }));
    const gate = deferred();
    phone.slowReads = gate.promise;
    void phone.ctx.controller.recheck();
    await rest();
    phone.native.freeze();
    silent();
    phone.native.leaveScreen();
    vi.setSystemTime(Date.now() + 16_000);
    phone.native.play();
    phone.native.hear(40 * MIN);
    phone.player.calls.length = 0;
    gate.resolve();
    await wait(30_000);
    phone.native.thaw();
    await wait(1_000);
    expect(phone.player.calls).toEqual([]);
    expect(phone.player.loaded).toMatchObject({ offsetMs: 40 * MIN });
  });

  test.each(SILENT)('%s: an overdue sleep timer pauses nothing', async (_how, silent) => {
    await started();
    await phone.ctx.controller.togglePlay();
    phone.ctx.controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
    await rest();
    phone.native.freeze();
    silent();
    phone.native.leaveScreen();
    vi.setSystemTime(Date.now() + 2 * MIN);
    phone.native.hear(12 * MIN);
    phone.player.calls.length = 0;
    await wait(30_000);
    phone.native.thaw();
    await wait(1_000);
    expect([phone.player.calls, phone.player.state]).toEqual([[], 'playing']);
  });

  test('never answers, on screen: what is heard is saved on the phone, and nothing is sent', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    phone.native.waits.mayWrite = never;
    phone.requests = [];
    phone.player.reach(12 * MIN);
    await wait(25_000);
    expect(minOf(phone.local())).toBe(12);
    expect(phone.requests.filter((m) => m !== 'GET')).toEqual([]);
    expect(phone.player.state).toBe('playing');
  });

  test('says no each time, though Bard is on screen: it is asked for the place every 2 s, not in a circle', async () => {
    await started();
    vi.spyOn(phone.native, 'mayWrite').mockResolvedValue(false);
    phone.native.calls = [];
    void phone.ctx.controller.togglePlay();
    await wait(10_000);
    expect(phone.native.calls.filter((c) => c === 'takeBack').length).toBeLessThan(8);
  });

  test('fails at once each time while Bard comes back: no circle either, and the place is kept', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    await phone.leave();
    phone.native.hear(40 * MIN);
    phone.native.stop();
    vi.spyOn(phone.native, 'mayWrite').mockRejectedValue(new Error('no'));
    phone.native.calls = [];
    void phone.comeBack();
    void phone.ctx.controller.togglePlay();
    await wait(10_000);
    expect(phone.native.calls.filter((c) => c === 'takeBack').length).toBeLessThan(8);
    expect(minOf(phone.local())).toBe(40);
  });

  test('a no from long ago is no answer either: nothing is loaded on it', async () => {
    await started();
    await phone.leave();
    phone.native.play();
    phone.native.hear(40 * MIN);
    const returned = deferred();
    phone.native.waits.returned = returned.promise;
    await phone.comeBack();
    const gate = deferred();
    phone.native.waits.mayWrite = gate.promise;
    phone.player.calls.length = 0;
    void phone.ctx.controller.togglePlay(); // to pause
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(Date.now() + 20 * MIN); // the page was stopped
    phone.native.waits.takeBack = returned.promise; // asked anew, a no may count again
    gate.resolve();
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(phone.player.calls).toEqual([]);
    returned.resolve();
    delete phone.native.waits.returned;
    delete phone.native.waits.takeBack;
    delete phone.native.waits.mayWrite;
    await wait(5_000);
    expect(phone.player.state).toBe('paused'); // the tap counted in the end
  });

  test('a speed that got no answer counts once it does', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    phone.native.waits.mayWrite = never;
    phone.ctx.controller.setSpeed(2);
    await wait(1_000);
    expect(phone.player.rate).toBe(1);
    delete phone.native.waits.mayWrite;
    await wait(4_000);
    await rest();
    expect([phone.player.rate, state().speed, phone.player.state]).toEqual([2, 2, 'playing']);
  });

  test('a book tapped while there is no answer opens once there is one', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    phone.player.reach(12 * MIN);
    phone.native.waits.mayWrite = never;
    const opened = phone.ctx.openBook(get(library).books[OTHER]!);
    await wait(1_000);
    delete phone.native.waits.mayWrite;
    await wait(5_000);
    await rest();
    expect((await opened).kind).toBe('none');
    expect(state().bookId).toBe(OTHER);
    expect(minOf(phone.local())).toBe(12);
  });

  test('with no answer at all the tap on a book ends with an error, not in silence', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    phone.native.waits.mayWrite = never;
    const opened = phone.ctx.openBook(get(library).books[OTHER]!).then(
      (r) => r.kind,
      () => 'failed',
    );
    await wait(60_000);
    expect(await Promise.race([opened, Promise.resolve('nothing')])).toBe('failed');
    expect(state().bookId).toBe(BOOK);
  });

  test('a tap on Pause that got no answer counts once it does', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    phone.native.waits.mayWrite = never;
    void phone.ctx.controller.togglePlay();
    await wait(1_000);
    expect(phone.player.state).toBe('playing');
    delete phone.native.waits.mayWrite;
    await wait(4_000);
    await rest();
    expect([phone.player.state, state().playing]).toEqual(['paused', false]);
  });

  test.each([500, 5_000, 20_000])('a yes that is %i ms old and arrives while Bard is away', async (ms) => {
    await started();
    await phone.ctx.controller.togglePlay();
    const gate = deferred();
    phone.native.waits.mayWrite = gate.promise;
    phone.ctx.controller.setSpeed(2);
    phone.player.reach(12 * MIN);
    void phone.ctx.controller.saveNow();
    phone.native.leaveScreen();
    await wait(ms);
    if (ms > 15_000) {
      phone.native.hear(40 * MIN);
      expect(phone.native.send()).not.toBe('nothing');
      phone.requests = [];
    }
    gate.resolve();
    delete phone.native.waits.mayWrite;
    await wait(20_000);
    if (ms > 15_000) expect(phone.requests).toEqual([]);
    phone.native.hear(41 * MIN);
    await phone.comeBack();
    await wait(3_000);
    await rest();
    expect([state().bookMs / MIN, state().playing, minOf(phone.local())]).toEqual([41, true, 41]);
  });
});

describe('what the native part gives back can not be read', () => {
  async function away(): Promise<void> {
    await started();
    await phone.leave();
    phone.native.play();
    phone.native.hear(40 * MIN);
    phone.native.stop();
  }
  const unread = () => [...phone.kv.map].filter(([key]) => key.startsWith('unreadable/')).map(([, value]) => JSON.stringify(value));

  test('a bad `known`: the kept place is taken, the rest is set aside, and Bard works, also after a restart', async () => {
    await away();
    phone.native.known = { record: { secret: 'x' } as unknown as ProgressRecord, version: 'v9', heard: true };
    await phone.comeBack();
    expect([minOf(phone.local()), state().bookMs / MIN, phone.native.kept, phone.native.ownsPlace]).toEqual([40, 40, null, false]);
    expect(unread()).toEqual([expect.stringContaining('secret')]);
    expect(warned.mock.calls.flat().join()).toMatch(/could not be read/);
    expect(warned.mock.calls.flat().join()).not.toMatch(/secret|v9|f-tress/);
    phone.kill();
    await phone.boot();
    expect((await phone.open(OTHER)).kind).toBe('none');
    expect(unread()).toHaveLength(1);
  });

  test.each<[string, (n: FakeNative) => void]>([
    ['`kept` without a time', (n) => void (n.kept = { ...n.kept!, listenedAt: 'soon' })],
    ['`moved`', (n) => void (n.moved = { from: {}, toMs: 'x' } as never)],
    ['`live`', (n) => void Object.assign(n, { sleep: { kind: 'minutes' } })],
    ['the pending places of `known`', (n) => void (n.known = { record: { ...phone.local(), pendingConflict: [null] } as never, version: 'v9', heard: true })],
  ])('a bad part: %s', async (_part, spoil) => {
    await away();
    spoil(phone.native);
    await phone.comeBack();
    await wait(3_000);
    expect(phone.native.ownsPlace).toBe(false);
    expect(unread()).toHaveLength(1);
    expect((await phone.open(OTHER)).kind).toBe('none');
  });

  test('all of it is nonsense', async () => {
    await away();
    vi.spyOn(phone.native, 'takeBack').mockResolvedValueOnce({ id: 1, place: 'garbage' as never });
    await phone.comeBack();
    expect(unread()).toEqual([expect.stringContaining('garbage')]);
    expect((await phone.open(OTHER)).kind).toBe('none');
  });
});

describe('smaller things', () => {
  test('a new title is handed over', async () => {
    await started();
    const { book, entry } = phone.ctx.controller.opened!;
    await phone.ctx.controller.updateDetails(book, { ...entry, meta: { ...entry.meta, title: 'Renamed' } });
    await rest();
    expect(phone.native.handoff!.book.title).toBe('Renamed');
  });

  test('left again before the native part heard that all was taken: what was heard since is stored', async () => {
    await started();
    await phone.leave();
    phone.native.fails.returned = 99;
    await phone.comeBack();
    await phone.open(OTHER);
    await phone.ctx.controller.togglePlay();
    phone.player.reach(15_000);
    await phone.leave();
    await rest();
    expect((phone.kv.map.get(`progress/${OTHER}`) as ProgressRecord).partOffsetMs).toBe(15_000);
    phone.native.fails.returned = 0;
  });

  /** Moved to the iPad's place, and Bard is closed with the bar up. */
  async function closedWithBar(): Promise<void> {
    await started();
    await wait(MIN);
    ipad(90);
    await phone.ctx.controller.recheck();
    await rest();
    expect(get(positionMove)).not.toBeNull();
  }
  async function again(): Promise<void> {
    phone.kill();
    phone.player.loaded = null;
    phone.native.onScreenNow = true;
    await phone.boot();
    await phone.open();
  }

  test('a kept move is shown again the next day, but not after 7 days', async () => {
    await closedWithBar();
    vi.setSystemTime(Date.now() + 24 * 60 * MIN);
    await again();
    expect(get(positionMove)).not.toBeNull();
    vi.setSystemTime(Date.now() + 7 * 24 * 60 * MIN);
    await again();
    expect(get(positionMove)).toBeNull();
    expect(phone.kv.map.has(`moved/${BOOK}`)).toBe(false);
  });

  test('it is gone once it was on screen for 15 s of playing, counted over restarts', async () => {
    await closedWithBar();
    for (const [i, up] of [true, true, false].entries()) {
      await phone.ctx.controller.togglePlay();
      await wait(6_000);
      phone.player.reach((91 + i) * MIN);
      phone.player.pause();
      await rest();
      expect(get(positionMove) !== null).toBe(up);
      await again();
      expect(state().bookMs).toBe((91 + i) * MIN);
      expect(get(positionMove) !== null).toBe(up);
    }
    expect(phone.kv.map.has(`moved/${BOOK}`)).toBe(false);
  });

  test('a page that was stopped, or off the screen, showed nothing meanwhile', async () => {
    await closedWithBar();
    await phone.ctx.controller.togglePlay();
    await wait(2_000);
    phone.native.freeze({ answers: true });
    phone.native.leaveScreen();
    vi.setSystemTime(Date.now() + 40 * MIN);
    phone.native.hear(95 * MIN);
    await wait(1_000);
    phone.native.thaw();
    await wait(20_000);
    await phone.comeBack();
    await wait(3_000);
    expect(get(positionMove)).toMatchObject({ previous: { partOffsetMs: 10 * MIN } });
    await again();
    expect(get(positionMove)).toMatchObject({ previous: { partOffsetMs: 10 * MIN } });
  });

  test('a choice that was cut short goes the same way', async () => {
    const [, { before, tap }] = TAPS[0]!;
    await before();
    phone.native.fails.putHandoff = 99;
    phone.slowReads = never;
    void tap().catch(() => {});
    await phone.leave();
    await wait(16_000);
    phone.native.play();
    phone.native.hear(120 * MIN);
    phone.native.stop();
    phone.native.fails.putHandoff = 0;
    phone.slowReads = null;
    const stored = phone.kv.map.get(`moved/${BOOK}`);
    for (const up of [true, true, false]) {
      await again();
      expect(get(positionMove) !== null).toBe(up);
      await phone.ctx.controller.togglePlay();
      await wait(8_000);
      phone.player.pause();
      await rest();
    }
    // Shown again without `cut`, its 7 days don't start anew.
    phone.kv.map.set(`moved/${BOOK}`, stored);
    for (const [days, up] of [[4, true], [4, false]] as const) {
      vi.setSystemTime(Date.now() + days * 24 * 60 * MIN);
      await again();
      expect(get(positionMove) !== null).toBe(up);
    }
  });

  test('a bar that was seen long enough does not come back, though it could not be deleted then', async () => {
    await closedWithBar();
    phone.kv.map.set(`moved/${BOOK}`, { ...(phone.kv.map.get(`moved/${BOOK}`) as object), shownMs: 15_000 });
    await again();
    expect(get(positionMove)).toBeNull();
    expect(phone.kv.map.has(`moved/${BOOK}`)).toBe(false);
  });

  test('from the moment Bard is off the screen nothing counts, also while it still finishes', async () => {
    await closedWithBar();
    await phone.ctx.controller.togglePlay();
    await wait(2_000);
    phone.slowReads = never;
    void phone.ctx.controller.recheck(); // Bard waits for this before it lets go
    await phone.leave();
    await wait(14_000);
    const { shownMs } = phone.kv.map.get(`moved/${BOOK}`) as { shownMs: number };
    expect(shownMs).toBeGreaterThan(1_000);
    expect(shownMs).toBeLessThan(3_000);
  });

  test('of what could not be read, the newest 5 are kept', async () => {
    await started();
    for (let i = 0; i < 8; i++) {
      await phone.leave();
      vi.spyOn(phone.native, 'takeBack').mockResolvedValueOnce({ id: 1, place: `garbage ${i}` as never });
      await phone.comeBack();
      await wait(3_000);
    }
    const kept = [...phone.kv.map].filter(([key]) => key.startsWith('unreadable/')).map(([, value]) => value);
    expect(kept.sort()).toEqual([3, 4, 5, 6, 7].map((i) => `garbage ${i}`));
  });

  test('the folder is read only after the native part heard that all is stored; another book opens at once', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    await phone.leave();
    // It plays files this device does not know the book by.
    phone.player.loaded!.sources = phone.player.loaded!.sources.map((s) => ({ ...s, fileId: `new-${s.fileId}` }));
    phone.native.handoff!.book.parts.forEach((p) => (p.fileId = `new-${p.fileId}`));
    phone.native.hear(40 * MIN);
    phone.slowReads = never;
    await phone.comeBack();
    expect(phone.native.ownsPlace).toBe(false);
    phone.player.reach(41 * MIN); // the sound goes on
    void phone.ctx.openBook(get(library).books[OTHER]!);
    await rest();
    expect(state().bookId).toBe(OTHER);
    expect(minOf(phone.local())).toBe(41);
  });
});

// ------------------------------------------------------------ fix round 2

describe('a place that was chosen is followed only once', () => {
  /** An Undo to minute 10 that native follows, and goes on from to minute 100. */
  async function followed(): Promise<Handoff> {
    const [, { before, tap }] = TAPS[0]!;
    await before();
    phone.slowReads = never;
    void tap().catch(() => {});
    await phone.leave();
    await wait(13_500);
    phone.native.play();
    expect(phone.player.loaded!.offsetMs).toBe(10 * MIN);
    phone.native.hear(100 * MIN);
    phone.native.stop();
    phone.slowReads = null;
    await wait(MIN);
    phone.native.latencyMs = 30;
    return structuredClone(phone.native.handoff!);
  }
  /** Until the native part has heard that all is stored, and not a moment longer. */
  async function returned(): Promise<void> {
    phone.native.showAgain();
    for (let i = 0; i < 400 && phone.native.ownsPlace; i++) {
      await vi.advanceTimersByTimeAsync(1);
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(phone.native.ownsPlace).toBe(false);
  }
  /** Played on for a minute from where native starts; then Bard is looked at. */
  async function endsAt101(): Promise<void> {
    phone.native.play();
    phone.native.hear(phone.player.loaded!.offsetMs + MIN);
    phone.native.stop();
    phone.native.latencyMs = 0;
  }
  async function shows101(): Promise<void> {
    await wait(3_000);
    await rest();
    expect([state().bookMs / MIN, minOf(phone.local()), drivePlace()]).toEqual([101, 101, 101]);
  }

  test('no hand-off after a return leads back there', async () => {
    await followed();
    phone.native.handoffs = [];
    await returned();
    await wait(1_000);
    expect(phone.native.handoffs.length).toBeGreaterThan(0);
    expect(phone.native.handoffs[0]!.goTo).toBeNull();
    // Later at most the place that came back, until the player is loaded there.
    for (const { goTo } of phone.native.handoffs) expect(goTo?.partOffsetMs ?? 100 * MIN).toBe(100 * MIN);
  });

  test.each([0, 10, 40, 100])('a glance at Bard, gone again %i ms after the return', async (ms) => {
    await followed();
    await returned();
    if (ms) await wait(ms);
    phone.native.leaveScreen();
    await wait(16_000);
    await endsAt101();
    await phone.comeBack();
    await shows101();
  });

  test('killed right after the first hand-off', async () => {
    await followed();
    phone.native.handoffs = [];
    await returned();
    for (let i = 0; i < 400 && phone.native.handoffs.length === 0; i++) {
      await vi.advanceTimersByTimeAsync(1);
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(phone.native.handoffs).toHaveLength(1);
    phone.kill();
    await endsAt101();
    phone.native.onScreenNow = true;
    await phone.boot();
    await phone.open();
    await shows101();
  });

  test('an old hand-off that arrives late, once more', async () => {
    const old = await followed();
    expect(old.goTo).toMatchObject({ partOffsetMs: 10 * MIN });
    await returned();
    phone.native.latencyMs = 0;
    await wait(1_000);
    await phone.native.putHandoff(old);
    phone.kill();
    await endsAt101();
    expect(phone.player.loaded!.offsetMs).toBe(101 * MIN);
  });

  test('not followed yet: a glance at Bard does not take it away', async () => {
    const [, { before, tap }] = TAPS[0]!;
    await before();
    phone.slowReads = never;
    void tap().catch(() => {});
    await phone.leave();
    await wait(13_500);
    phone.native.latencyMs = 30;
    await returned();
    phone.native.leaveScreen();
    await wait(16_000);
    phone.native.play();
    expect(phone.player.loaded!.offsetMs).toBe(10 * MIN);
  });

  test('nor does a restart of the page, while Drive does not answer', async () => {
    const [, { before, tap }] = TAPS[0]!;
    await before();
    phone.slowReads = never;
    void tap().catch(() => {});
    await phone.leave();
    await wait(13_500);
    phone.kill();
    phone.native.onScreenNow = true;
    const booted = phone.boot();
    await wait(10_000);
    void booted;
    expect(phone.native.ownsPlace).toBe(false);
    phone.native.leaveScreen();
    await wait(16_000);
    phone.native.play();
    expect(phone.player.loaded!.offsetMs).toBe(10 * MIN);
  });

  test('chosen again later, it is followed again', async () => {
    await followed();
    await returned();
    phone.native.latencyMs = 0;
    await wait(3_000);
    ipad(120);
    await phone.ctx.controller.recheck();
    await rest();
    expect(state().bookMs).toBe(120 * MIN);
    phone.slowReads = never;
    void phone.ctx.services.undoMove().catch(() => {});
    await phone.leave();
    await wait(13_500);
    phone.native.play();
    expect(phone.player.loaded!.offsetMs).toBe(100 * MIN);
  });
});

describe('Bard is opened while native looks in Drive before a late Play', () => {
  /** Paused at 10 long ago, the iPad was at 90 since. Play, and Bard is opened during the look; then it ends with `found`. */
  async function opened(found: () => void): Promise<void> {
    await started();
    await phone.leave();
    await wait(20 * MIN);
    ipad(90);
    await wait(5 * MIN);
    const gate = deferred();
    phone.native.looking = gate.promise;
    phone.requests = [];
    await phone.comeBack();
    await wait(1_500);
    // The place is native still, so nothing is saved, sent or commanded.
    expect([phone.requests, minOf(phone.local()), phone.queued()]).toEqual([[], 10, false]);
    found();
    phone.native.play();
    phone.native.looking = null;
    gate.resolve();
    await rest();
  }

  test('it found the later place: that one plays on, is in Drive, and Undo has the one here', async () => {
    await opened(() => {
      const { record, base } = phone.native.handoff!;
      phone.native.known = { record: remoteRecord(drive)!, version: drive.appData(NAME)!.version, heard: false };
      const { partFileId, partOffsetMs, bookPositionMs, speed, finished, listenedAt } = record as ProgressRecord;
      phone.native.moved = { from: { partFileId, partOffsetMs, bookPositionMs, speed, finished, listenedAt: listenedAt!, base }, toMs: 90 * MIN, deviceName: 'iPad' };
      phone.player.loaded = { ...phone.player.loaded!, partIndex: 0, offsetMs: 90 * MIN };
    });
    expect(state()).toMatchObject({ bookMs: 90 * MIN, playing: true });
    expect(remoteRecord(drive)).toMatchObject({ deviceId: 'ipad', partOffsetMs: 90 * MIN });
    const undo = { deviceName: 'iPad', previous: { partOffsetMs: 10 * MIN } };
    expect(get(positionMove)).toMatchObject(undo);
    phone.player.reach(91 * MIN);
    await wait(10_000);
    expect(get(positionMove)).toMatchObject(undo);
    phone.player.pause();
    await wait(3_000);
    expect(remoteRecord(drive)).toMatchObject({ deviceId: phone.ctx.device.id, partOffsetMs: 91 * MIN });
    expect(remoteRecord(drive)!.pendingConflict).toBeUndefined();
    expect(get(openResult)).toBeNull();
  });
});

/**
 * Ruling R22: natively, Play went from minute 40 to the iPad's 90, and that was heard on to 130, not in
 * Drive. Then the iPad was at 200. A second move would have dropped the 130, so native stayed, and sends
 * nothing more.
 */
describe('a second move that native did not make, as it held unsent listening', () => {
  /** Off screen, just before Bard is opened. */
  async function left(follow = true, playing = false): Promise<void> {
    await started(follow);
    await phone.leave();
    phone.native.play();
    phone.native.hear(40 * MIN);
    phone.native.stop();
    const from = phone.native.kept!;
    await wait(2 * MIN);
    ipad(90);
    phone.native.known = { record: remoteRecord(drive)!, version: drive.appData(NAME)!.version, heard: false };
    phone.native.kept = null;
    phone.native.moved = { from, toMs: 90 * MIN, deviceName: 'iPad' };
    await wait(1_000);
    phone.native.play();
    phone.native.hear(130 * MIN);
    phone.native.stop();
    await wait(2 * MIN);
    ipad(200);
    await wait(MIN);
    if (!playing) return;
    phone.native.play();
    phone.native.hear(131 * MIN);
  }
  /** What the question offers, in minutes. */
  const offered = (): number[] => {
    const places = [...JSON.stringify(get(openResult) ?? null).matchAll(/"partOffsetMs":(\d+)/g)].map((m) => Number(m[1]) / MIN);
    return [...new Set(places)].sort((a, b) => a - b);
  };
  const bar40 = { previous: { partOffsetMs: 40 * MIN } };

  test.each([true, false])('it asks, and Undo still leads to the place before the first move; following: %s', async (follow) => {
    await left(follow);
    await phone.comeBack();
    await wait(3_000);
    expect(offered()).toEqual([130, 200]);
    expect(get(positionMove)).toMatchObject(bar40);
    expect(phone.kv.map.get(`moved/${BOOK}`)).toMatchObject({ move: bar40 });
  });

  test('while it plays the sound goes on; the pause asks', async () => {
    await left(true, true);
    phone.player.calls.length = 0;
    await phone.comeBack();
    await wait(3_000);
    expect(phone.player.calls.filter((c) => /load|play|pause|seek/.test(c))).toEqual([]);
    expect(state()).toMatchObject({ bookMs: 131 * MIN, playing: true });
    phone.player.reach(132 * MIN);
    await wait(MIN);
    // The bar has been on screen long enough by now, and nobody wanted it.
    expect(get(positionMove)).toBeNull();
    phone.player.pause();
    await wait(3_000);
    expect(offered()).toEqual(expect.arrayContaining([132, 200]));
  });

  test('the page ends while it plays: it asks next time', async () => {
    await left(true, true);
    await phone.comeBack();
    await wait(MIN);
    phone.kill();
    phone.player.loaded = null;
    phone.player.state = 'idle';
    phone.native.onScreenNow = true;
    await phone.boot();
    await phone.open();
    await wait(3_000);
    expect(offered()).toEqual(expect.arrayContaining([131, 200]));
  });

  test('answered: the place that was not chosen is not asked about again, and Undo still leads back', async () => {
    await left();
    await phone.comeBack();
    await wait(3_000);
    const question = get(openResult)!;
    if (question.kind === 'conflict') await phone.ctx.controller.chooseEntry(question.entries.find((e) => e.deviceId === 'ipad')!);
    else if (question.kind === 'other-device') await phone.ctx.controller.choose(question.remote);
    await wait(3_000);
    expect([get(openResult), state().bookMs / MIN, drivePlace()]).toEqual([null, 200, 200]);
    expect(get(positionMove)).toMatchObject(bar40);
    await phone.ctx.controller.recheck();
    await rest();
    expect(get(openResult)).toBeNull();
  });

  test('the page ends before Drive has answered: it asks next time', async () => {
    await left();
    phone.offline = true;
    await phone.comeBack();
    phone.kill();
    phone.player.loaded = null;
    phone.native.onScreenNow = true;
    phone.offline = false;
    await phone.boot();
    await phone.open();
    await wait(3_000);
    expect(offered()).toEqual([130, 200]);
    expect(phone.kv.map.get(`moved/${BOOK}`)).toMatchObject({ move: bar40 });
  });

  test('what was heard comes only with the second answer: it asks all the same', async () => {
    await left();
    const { kept } = phone.native;
    phone.native.kept = null;
    phone.player.loaded!.offsetMs = 90 * MIN;
    const gate = deferred();
    phone.native.waits.returned = gate.promise;
    await phone.comeBack();
    phone.native.kept = kept;
    phone.player.loaded!.offsetMs = 130 * MIN;
    gate.resolve();
    await wait(3_000);
    expect(offered()).toEqual([130, 200]);
    expect(get(positionMove)).toMatchObject(bar40);
  });

  test.each(['the iPad', 'the phone', 'nobody'])('native could not follow the later place and played on, then Bard is opened: it asks; chosen: %s', async (chosen) => {
    await left();
    // Listened to here after the iPad, so the place here is the newest.
    phone.native.play();
    phone.native.hear(131 * MIN);
    phone.native.stop();
    await phone.comeBack();
    await wait(3_000);
    expect(offered()).toEqual([131, 200]);
    expect(get(positionMove)).toMatchObject(bar40);
    /** Every place that Drive has. */
    const inDrive = (): number[] => [remoteRecord(drive)!, ...(remoteRecord(drive)!.pendingConflict ?? [])].map(minOf).sort((a, b) => a - b);
    if (chosen === 'nobody') {
      await wait(5 * MIN);
      expect(inDrive()).toEqual([131, 200]);
      phone.kill();
      phone.player.loaded = null;
      phone.player.state = 'idle';
      await phone.boot();
      await phone.open();
      await wait(3_000);
      expect([offered(), inDrive()]).toEqual([[131, 200], [131, 200]]);
      return;
    }
    const isTheirs = chosen === 'the iPad';
    const question = get(openResult)!;
    if (question.kind === 'conflict') await phone.ctx.controller.chooseEntry(question.entries.find((e) => (e.deviceId === 'ipad') === isTheirs)!);
    else if (question.kind === 'other-device') await phone.ctx.controller.choose(isTheirs ? question.remote : question.local!);
    await wait(3_000);
    const min = isTheirs ? 200 : 131;
    expect([get(openResult), state().bookMs / MIN, inDrive()]).toEqual([null, min, [min]]);
    expect(get(positionMove)).toMatchObject(bar40);
  });

  test('the stored move can not be read: it asks', async () => {
    await left();
    const gate = deferred();
    phone.slowReads = gate.promise;
    await phone.comeBack();
    const real = phone.kv.get;
    phone.kv.get = async <T>(key: string) => {
      if (key.startsWith('moved/')) throw new Error('the storage does not answer');
      return real<T>(key);
    };
    phone.slowReads = null;
    gate.resolve();
    await wait(3_000);
    phone.kv.get = real;
    expect(offered()).toEqual([130, 200]);
    expect(phone.kv.map.get(`moved/${BOOK}`)).toMatchObject({ move: bar40 });
  });

  test('once what was heard is in Drive, Bard follows again', async () => {
    await left();
    const theirs = remoteRecord(drive)!;
    drive.writeAppData(NAME, JSON.stringify(phone.native.known!.record));
    phone.native.known = { ...phone.native.known!, version: drive.appData(NAME)!.version };
    phone.native.kept = { ...phone.native.kept!, base: phone.native.known.version };
    await phone.comeBack();
    await wait(3_000);
    expect(drivePlace()).toBe(130);
    await wait(2 * MIN);
    ipad(theirs.partOffsetMs / MIN);
    await phone.ctx.controller.recheck();
    await rest();
    expect([get(openResult), state().bookMs / MIN]).toEqual([null, 200]);
  });
});

describe('an Undo nobody had time to use', () => {
  const from40 = { previous: { partOffsetMs: 40 * MIN } };
  /** Natively, Play went from minute 40 to the iPad's 90 and goes on. */
  async function plays(): Promise<void> {
    await started();
    await phone.leave();
    phone.native.play();
    phone.native.hear(40 * MIN);
    phone.native.stop();
    const from = phone.native.kept!;
    await wait(2 * MIN);
    ipad(90);
    phone.native.known = { record: remoteRecord(drive)!, version: drive.appData(NAME)!.version, heard: false };
    phone.native.kept = null;
    phone.native.moved = { from, toMs: 90 * MIN, deviceName: 'iPad' };
    await wait(1_000);
    phone.native.play();
    phone.native.hear(91 * MIN);
  }
  async function restart(): Promise<void> {
    phone.kill();
    phone.native.onScreenNow = true;
    await phone.boot();
    await rest();
  }

  test('the page ends after a second while the sound goes on: the bar is there next time', async () => {
    await plays();
    await phone.comeBack();
    await wait(1_000);
    expect(get(positionMove)).toMatchObject(from40);
    phone.kill();
    phone.native.hear(150 * MIN);
    await wait(60 * MIN);
    await restart();
    expect(state().bookMs).toBe(150 * MIN);
    expect(get(positionMove)).toMatchObject(from40);
    await phone.ctx.services.undoMove();
    await rest();
    expect([state().bookMs / MIN, drivePlace()]).toEqual([40, 40]);
  });

  test('the move lands as the screen goes off', async () => {
    await started();
    await wait(MIN);
    ipad(90);
    const gate = deferred();
    phone.slowReads = gate.promise;
    void phone.ctx.controller.recheck();
    await rest();
    phone.native.leaveScreen();
    gate.resolve();
    phone.slowReads = null;
    await wait(16_000);
    phone.native.play();
    phone.native.hear(150 * MIN);
    await wait(MIN);
    await restart();
    expect(state().bookMs).toBe(150 * MIN);
    expect(get(positionMove)).toMatchObject({ previous: { partOffsetMs: 10 * MIN } });
  });
});

// ------------------------------------------------------------ fix round 3

const HOUR = 60 * MIN;
const setBack = (): void => void vi.setSystemTime(Date.now() - HOUR);

describe('a book whose opening was cut short', () => {
  test('is not opened again over the sound native plays of it', async () => {
    await started();
    phone.slowReads = never;
    const opened = phone.ctx.openBook(get(library).books[BOOK]!);
    await wait(100);
    await phone.leave();
    await wait(14_000);
    phone.native.play();
    phone.native.hear(41 * MIN);
    phone.slowReads = null;
    phone.player.calls.length = 0;
    await phone.comeBack();
    await wait(5_000);
    expect(phone.player.calls).toEqual([]);
    expect([state().bookMs / MIN, state().playing, phone.player.state]).toEqual([41, true, 'playing']);
    expect((await opened).kind).toBe('superseded'); // by what the listener did meanwhile
  });

  test('nor over another book that the listener started since', async () => {
    await started();
    phone.native.fails.putHandoff = 99;
    phone.slowReads = never;
    const opened = phone.ctx.openBook(get(library).books[OTHER]!);
    await wait(100);
    await phone.leave();
    await wait(16_000);
    phone.native.play();
    phone.native.hear(41 * MIN);
    phone.slowReads = null;
    phone.native.fails.putHandoff = 0;
    phone.player.calls.length = 0;
    await phone.comeBack();
    await wait(5_000);
    expect(phone.player.calls).toEqual([]);
    expect([state().bookId, state().bookMs / MIN, phone.player.state]).toEqual([BOOK, 41, 'playing']);
    expect((await opened).kind).toBe('superseded');
  });
});

test('an Undo tapped while a look hangs is stored at once, and a glance does not take it away', async () => {
  const [, { before, tap }] = TAPS[0]!;
  await before();
  phone.slowReads = never;
  void phone.ctx.controller.recheck();
  await rest();
  void tap().catch(() => {});
  await rest();
  expect(minOf(phone.local())).toBe(10);
  await phone.leave();
  await wait(6_000);
  await phone.comeBack();
  await phone.leave();
  await wait(16_000);
  phone.native.play();
  expect(phone.player.loaded!.offsetMs).toBe(10 * MIN);
  phone.native.hear(15 * MIN);
  phone.native.stop();
  phone.slowReads = null;
  await phone.comeBack();
  await wait(20_000); // the reads that hang have a limit
  expect([state().bookMs / MIN, minOf(phone.local()), drivePlace(), get(positionMove)]).toEqual([15, 15, 15, null]);
});

test('a choice that could not be stored is not taken for one that native has', async () => {
  const [, { before, tap }] = TAPS[0]!;
  await before();
  const full = deferred();
  const resolve = vi.spyOn(phone.ctx.sync, 'resolve').mockReturnValue(full.promise.then(() => Promise.reject(new Error('disk full'))));
  void tap().catch(() => {});
  await phone.leave();
  await wait(14_000);
  full.resolve();
  resolve.mockRestore();
  await phone.comeBack();
  await wait(3_000);
  await rest();
  expect([state().bookMs, get(positionMove)?.previous?.partOffsetMs]).toEqual([90 * MIN, 10 * MIN]);
});

test('a choice native never heard of does not lead back from what it played on to', async () => {
  const [, { before, tap }] = TAPS[0]!;
  await before();
  phone.native.fails.putHandoff = 99;
  phone.slowReads = never;
  void tap().catch(() => {});
  await phone.leave();
  await wait(16_000);
  phone.native.play();
  phone.native.hear(100 * MIN);
  phone.native.stop();
  phone.native.fails.putHandoff = 0;
  await phone.comeBack();
  await phone.leave();
  await wait(16_000);
  phone.native.play();
  expect(phone.player.loaded!.offsetMs).toBe(100 * MIN);
});

test('an Undo tapped while an automatic move is being loaded is still where native starts', async () => {
  const [, { before, tap }] = TAPS[0]!;
  await before();
  ipad(95);
  const loading = deferred();
  const load = phone.player.load.bind(phone.player);
  vi.spyOn(phone.player, 'load').mockImplementationOnce(async (...args) => (await loading.promise, load(...args)));
  void phone.ctx.controller.recheck();
  await rest();
  phone.slowReads = never;
  void tap().catch(() => {});
  await rest();
  loading.resolve();
  await rest();
  await phone.leave();
  await wait(16_000);
  phone.native.play();
  expect(phone.player.loaded!.offsetMs).toBe(10 * MIN);
});

describe('the clock of the phone is set back', () => {
  /** Moved from 10 to the iPad's 90, with the bar up. */
  const before = () => TAPS[0]![1].before();
  /** Undo with a slow Drive, and off the screen. */
  async function undoAndLock(): Promise<void> {
    phone.slowReads = never;
    void phone.ctx.services.undoMove().catch(() => {});
    await phone.leave();
    await wait(13_500);
  }
  async function hears(from: number, to: number): Promise<void> {
    phone.native.play();
    expect(phone.player.loaded!.offsetMs / MIN).toBe(from);
    phone.native.hear(to * MIN);
    phone.native.stop();
  }
  async function shows(min: number): Promise<void> {
    phone.slowReads = null;
    await phone.comeBack();
    await wait(3_000);
    await rest();
    expect([state().bookMs / MIN, minOf(phone.local()), drivePlace()]).toEqual([min, min, min]);
  }

  test('between the tap and native listening', async () => {
    await before();
    await undoAndLock();
    setBack();
    await hears(10, 100);
    await shows(100);
    await phone.leave();
    await wait(1_000);
    await hears(100, 101);
    await shows(101);
  });

  test('between native listening and the tap', async () => {
    await before();
    await phone.leave();
    await wait(1_000);
    await hears(90, 95);
    await shows(95);
    expect(get(positionMove)).toMatchObject({ previous: { partOffsetMs: 10 * MIN } });
    setBack();
    await undoAndLock();
    await hears(10, 15);
    await shows(15);
  });

  test('and the page is ended right after the tap: the choice stands', async () => {
    await before();
    await phone.leave();
    await wait(1_000);
    await hears(90, 95);
    await shows(95);
    setBack();
    phone.slowReads = never;
    void phone.ctx.services.undoMove().catch(() => {});
    await rest();
    phone.kill();
    phone.slowReads = null;
    phone.player.loaded = null;
    await phone.boot();
    await phone.open();
    await wait(3_000);
    expect([state().bookMs / MIN, drivePlace()]).toEqual([10, 10]);
  });

  test('then listened to on screen, and natively, and on screen', async () => {
    await started();
    setBack();
    await phone.hear(12);
    expect([minOf(phone.local()), drivePlace()]).toEqual([12, 12]);
    await phone.leave();
    await wait(1_000);
    setBack();
    await hears(12, 40);
    await shows(40);
    setBack();
    await phone.hear(42);
    expect([state().bookMs / MIN, minOf(phone.local()), drivePlace()]).toEqual([42, 42, 42]);
    phone.kill();
    phone.player.loaded = null;
    await phone.boot();
    await phone.open();
    expect(state().bookMs / MIN).toBe(42);
  });

  test('a second Undo, after the first was followed', async () => {
    await before();
    await undoAndLock();
    await hears(10, 100);
    await shows(100);
    ipad(120);
    await phone.ctx.controller.recheck();
    await rest();
    expect(state().bookMs / MIN).toBe(120);
    vi.setSystemTime(Date.now() - 6 * HOUR);
    await undoAndLock();
    await hears(100, 103);
    await shows(103);
  });

  test('an old hand-off once more, after the clock went back', async () => {
    await before();
    await undoAndLock();
    const old = structuredClone(phone.native.handoff!);
    await hears(10, 100);
    await shows(100);
    setBack();
    await phone.native.putHandoff(old);
    phone.kill();
    await hears(100, 101);
  });

  test('sound that goes on while nobody has taken hold of it still counts', async () => {
    await started();
    await phone.ctx.controller.togglePlay();
    await phone.leave();
    phone.player.loaded!.sources = phone.player.loaded!.sources.map((s) => ({ ...s, fileId: `new-${s.fileId}` }));
    phone.native.handoff!.book.parts.forEach((p) => (p.fileId = `new-${p.fileId}`));
    phone.native.hear(40 * MIN);
    setBack();
    phone.slowReads = never;
    await phone.comeBack();
    phone.player.reach(41 * MIN);
    void phone.ctx.openBook(get(library).books[OTHER]!);
    await rest();
    expect(minOf(phone.local())).toBe(41);
  });

  test('the service starts anew after it went there', async () => {
    await before();
    await undoAndLock();
    await hears(10, 100);
    setBack();
    phone.native.restart();
    await hears(100, 101);
    await shows(101);
  });
});

// ------------------------------------------------------------ fix round 4

/** Where the book is, in minutes: on screen, on the phone and in Drive; and where Undo goes. */
const everywhere = () => [state().bookMs / MIN, minOf(phone.local()), drivePlace(), get(positionMove) ? minOf(get(positionMove)!.previous) : null];
const S5 = 5 / 60;
type Clock = 'right' | 'the iPad 5 min ahead' | 'the iPad 3 h ahead' | 'this one set back 1 h';
const CLOCKS: Clock[] = ['right', 'the iPad 5 min ahead', 'the iPad 3 h ahead', 'this one set back 1 h'];

/** The phone has followed the iPad from 10 to 20, and its bar is closed. */
async function followedIpad(clock: Clock): Promise<void> {
  await started();
  await wait(MIN);
  const now = Date.now();
  vi.setSystemTime(now + (clock === 'the iPad 5 min ahead' ? 5 * MIN : clock === 'the iPad 3 h ahead' ? 3 * HOUR : 0));
  ipad(20);
  vi.setSystemTime(now);
  await phone.ctx.controller.recheck();
  await rest();
  phone.ctx.services.dismissMove();
  await rest();
  expect(everywhere()).toEqual([20, 20, 20, null]);
}
const turnBack = (clock: Clock): void => {
  if (clock === 'this one set back 1 h') setBack();
};
/** Native plays on to here from wherever it stands. */
function nativeTo(min: number): void {
  phone.native.play();
  phone.native.hear(min * MIN);
}
/** Bard comes back and has stored what native had; `meanwhile` happens before native hears of that. */
async function backWhile(meanwhile: () => unknown): Promise<void> {
  const gate = deferred();
  phone.native.waits.returned = gate.promise;
  await phone.comeBack();
  await meanwhile();
  await rest();
  delete phone.native.waits.returned;
  gate.resolve();
  await wait(3_000);
}
/** Android ends the whole process: the page, and the service with what it had loaded. */
function processEnds(): void {
  phone.kill();
  phone.native.restart();
}
async function startAgain(): Promise<void> {
  phone.native.onScreenNow = true;
  await phone.boot();
  await wait(3_000);
}
/** What native held at each moment at which the screens owned the place. */
function holdsNothing(): void {
  expect(phone.native.ownsPlace).toBe(false);
  expect([phone.native.kept, phone.native.known, phone.native.moved]).toEqual([null, null, null]);
}

describe('native saves once more before it hears that its place is stored', () => {
  async function lateSave(clock: Clock): Promise<void> {
    await followedIpad(clock);
    await phone.leave();
    await wait(1_000);
    nativeTo(40);
    await wait(MIN);
    await backWhile(() => phone.native.hear((40 + S5) * MIN));
    holdsNothing();
    expect(everywhere()).toEqual([40 + S5, 40 + S5, expect.any(Number), null]);
    turnBack(clock);
    phone.player.reach(100 * MIN);
    phone.player.pause();
    await wait(1_000);
    expect(everywhere()).toEqual([100, 100, 100, null]);
  }

  test.each(CLOCKS)('then the book is heard on screen, and Bard left for a minute; clock: %s', async (clock) => {
    await lateSave(clock);
    await phone.leave();
    await wait(MIN);
    await phone.comeBack();
    await wait(3_000);
    expect(everywhere()).toEqual([100, 100, 100, null]);
  });

  test.each(CLOCKS)('then the service starts anew off the screen: Play goes on from what was heard on screen; clock: %s', async (clock) => {
    await lateSave(clock);
    await phone.leave();
    await wait(MIN);
    phone.native.restart();
    phone.native.play();
    expect(minOf(phone.player.loaded as never) || phone.player.loaded!.offsetMs / MIN).toBe(100);
    phone.native.hear(105 * MIN);
    phone.native.stop();
    await phone.comeBack();
    await wait(3_000);
    expect(everywhere()).toEqual([105, 105, 105, null]);
  });
});

describe('back, heard on screen, away, heard natively, back', () => {
  test.each(CLOCKS)('native listening wins; clock: %s', async (clock) => {
    await followedIpad(clock);
    await phone.leave();
    await wait(1_000);
    nativeTo(40);
    phone.native.stop();
    await phone.comeBack();
    await phone.hear(60);
    turnBack(clock);
    await phone.hear(70);
    await wait(1_000);
    await phone.leave();
    await wait(MIN);
    turnBack(clock);
    nativeTo(80);
    phone.native.stop();
    await phone.comeBack();
    await wait(3_000);
    expect(everywhere()).toEqual([80, 80, 80, null]);
    holdsNothing();
  });
});

describe('the process ends before the first hand-off after a return', () => {
  test.each([
    ['not sent yet', false],
    ['sent', true],
  ])('a headset goes on from the place that was given back, %s', async (_name, sent) => {
    await started();
    await phone.leave();
    nativeTo(40);
    phone.native.stop();
    if (sent) expect(phone.native.send()).toBe('write');
    phone.native.waits.putHandoff = never;
    await phone.comeBack();
    expect(minOf(phone.local())).toBe(40);
    holdsNothing();
    processEnds();
    phone.native.onScreenNow = false;
    delete phone.native.waits.putHandoff;
    await wait(MIN);
    phone.native.play();
    expect(phone.player.loaded!.offsetMs / MIN).toBe(40);
    phone.native.hear(42 * MIN);
    phone.native.stop();
    await startAgain();
    expect(everywhere()).toEqual([42, 42, 42, null]);
  });
});

describe('hand-offs that never arrive', () => {
  /** Heard on screen from 20 to 30; native still has the hand-off with 20. */
  async function to30(clock: Clock, offline: boolean): Promise<void> {
    await followedIpad(clock);
    phone.native.fails.putHandoff = 999;
    phone.offline = offline;
    for (let min = 21; min <= 30; min++) {
      await phone.hear(min);
      await wait(MIN);
    }
    await phone.leave();
    await wait(16_000);
    turnBack(clock);
  }
  async function shows(): Promise<void> {
    phone.native.fails.putHandoff = 0;
    phone.offline = false;
    await phone.comeBack();
    await wait(6_000);
  }

  test.each(CLOCKS.flatMap((c) => [[c, true], [c, false]] as const))('native goes on from the player: it wins; clock: %s, offline: %s', async (clock, offline) => {
    await to30(clock, offline);
    nativeTo(60);
    phone.native.stop();
    await shows();
    expect(everywhere()).toEqual([60, 60, 60, null]);
  });

  test.each(CLOCKS)('the service starts anew and goes on from the old one: it wins, and Undo has the place here; clock: %s', async (clock) => {
    await to30(clock, true);
    phone.native.restart();
    nativeTo(22);
    phone.native.stop();
    await shows();
    expect(everywhere()).toEqual([22, 22, 22, 30]);
    await phone.ctx.services.undoMove();
    await rest();
    expect(everywhere()).toEqual([30, 30, 30, null]);
  });
});

describe('a choice made during a return', () => {
  /** Native plays at 91, where the iPad had been at 90; the bar offers 10. */
  async function before(): Promise<void> {
    await started();
    await wait(MIN);
    ipad(90);
    await phone.ctx.controller.recheck();
    await rest();
    expect(get(positionMove)).toMatchObject({ previous: { partOffsetMs: 10 * MIN } });
    await phone.leave();
    await wait(1_000);
    nativeTo(91);
  }

  test.each(['during the first round', 'and again'])('an Undo stands, though native saves around it, %s', async (when) => {
    await before();
    await backWhile(async () => {
      phone.native.hear((91 + S5) * MIN);
      void phone.ctx.services.undoMove();
      if (when === 'and again') {
        await rest();
        phone.native.hear(phone.player.loaded!.offsetMs + 5_000);
      }
    });
    holdsNothing();
    const place = when === 'and again' ? 10 + S5 : 10;
    phone.player.pause();
    await wait(1_000);
    expect(everywhere()).toEqual([place, place, place, null]);
    await phone.leave();
    await wait(MIN);
    await phone.comeBack();
    await wait(3_000);
    expect(everywhere()).toEqual([place, place, place, null]);
  });

  test('the process of the page ends right after the tap, and native plays on: that wins, and the choice is in the bar', async () => {
    await before();
    phone.native.waits.returned = never;
    phone.slowReads = never;
    await phone.comeBack();
    // Stored, but the player gets no command any more.
    vi.spyOn(phone.ctx.controller as never as { arrive: () => Promise<boolean> }, 'arrive').mockReturnValue(never);
    void phone.ctx.services.undoMove().catch(() => {});
    await rest();
    expect(minOf(phone.local())).toBe(10);
    phone.kill();
    phone.slowReads = null;
    delete phone.native.waits.returned;
    await wait(5 * MIN);
    nativeTo(95);
    phone.native.stop();
    await startAgain();
    expect(everywhere()).toEqual([95, 95, 95, 10]);
  });

  test('an answer to a question, in the same way', async () => {
    await started(false);
    await wait(MIN);
    ipad(90);
    await phone.leave();
    nativeTo(40);
    phone.native.stop();
    phone.native.fails.returned = 1; // else nothing is looked for until then
    await phone.comeBack();
    phone.native.waits.returned = never;
    await phone.ctx.controller.recheck();
    await rest();
    const question = get(openResult);
    expect(question).not.toBeNull();
    phone.slowReads = never;
    const { sync } = phone.ctx;
    const asked = question as Extract<typeof question, { kind: 'other-device' }>;
    void sync.resolve(BOOK, { ...asked!.remote, partOffsetMs: 80 * MIN, bookPositionMs: 80 * MIN }, { asked: asked! }).catch(() => {});
    await rest();
    expect(minOf(phone.local())).toBe(80);
    phone.kill();
    phone.slowReads = null;
    delete phone.native.waits.returned;
    await wait(MIN);
    nativeTo(42);
    phone.native.stop();
    await startAgain();
    await phone.open();
    const shown = JSON.stringify([get(openResult), get(positionMove)]);
    expect(shown).toContain(String(42 * MIN));
    expect(shown).toContain(String(80 * MIN));
  });
});

describe('confirming', () => {
  async function awayAt(min: number): Promise<void> {
    await started();
    await phone.leave();
    nativeTo(min);
  }

  test('the answer gets lost: the same id is accepted again, and what was heard since stays', async () => {
    await awayAt(40);
    phone.native.lostAnswers = 1;
    await phone.comeBack();
    expect(phone.native.ownsPlace).toBe(false);
    phone.player.reach(41 * MIN);
    phone.player.pause();
    await wait(3_000);
    expect(phone.native.calls.filter((c) => c === 'takeBack')).toHaveLength(2); // at the start, and now
    expect(everywhere()).toEqual([41, 41, 41, null]);
    holdsNothing();
  });

  test('the service starts anew in between: no id from before counts', async () => {
    await awayAt(40);
    phone.native.stop();
    await backWhile(() => phone.native.restart());
    holdsNothing();
    expect(everywhere()).toEqual([40, 40, 40, null]);
  });

  test('Bard has left when it arrives: native keeps all of it, and gives it again', async () => {
    await awayAt(40);
    const gate = deferred();
    phone.native.waits.returned = gate.promise;
    await phone.comeBack();
    phone.native.leaveScreen();
    delete phone.native.waits.returned;
    gate.resolve();
    await wait(1_000);
    expect([phone.native.ownsPlace, minOf(phone.native.kept)]).toEqual([true, 40]);
    phone.native.restart();
    phone.native.play();
    expect(phone.player.loaded!.offsetMs / MIN).toBe(40);
    phone.native.hear(45 * MIN);
    phone.native.stop();
    await phone.comeBack();
    await wait(3_000);
    expect(everywhere()).toEqual([45, 45, 45, null]);
  });

  test('Bard leaves while something newer is being stored', async () => {
    await awayAt(40);
    const { sync } = phone.ctx;
    const takeBack = sync.takeBack.bind(sync);
    let times = 0;
    vi.spyOn(sync, 'takeBack').mockImplementation(async (...a) => {
      if (++times === 2) phone.native.leaveScreen();
      return takeBack(...a);
    });
    await backWhile(() => phone.native.hear(41 * MIN));
    expect([times, phone.native.ownsPlace, minOf(phone.native.kept)]).toEqual([2, true, 41]);
    phone.native.hear(50 * MIN);
    phone.native.stop();
    await phone.comeBack();
    await wait(3_000);
    expect(everywhere()).toEqual([50, 50, 50, null]);
  });

  test('something newer every time: no circle, the book can be used, nothing is sent, and nothing is lost', async () => {
    await awayAt(40);
    const { native } = phone;
    const returned = native.returned.bind(native);
    let on = true;
    let asked = 0;
    vi.spyOn(native, 'returned').mockImplementation(async (id) => {
      asked++;
      if (on) native.hear(phone.player.loaded!.offsetMs + 1_000);
      return returned(id);
    });
    phone.requests = [];
    await phone.comeBack();
    expect(asked).toBe(3);
    await wait(60_000);
    expect(asked).toBeLessThan(36);
    expect(asked).toBeGreaterThan(25);
    expect(phone.requests.filter((m) => m !== 'GET')).toEqual([]);
    expect(state()).toMatchObject({ playing: true, awaitingDecision: false });
    expect(state().bookMs).toBe(phone.player.loaded!.offsetMs);
    await phone.ctx.controller.togglePlay();
    await rest();
    on = false;
    await wait(8_000);
    const end = phone.player.loaded!.offsetMs / MIN;
    expect(end).toBeGreaterThan(40.4);
    expect(everywhere()).toEqual([end, end, end, null]);
    holdsNothing();
  });

  test('another book is opened during it: both places are kept', async () => {
    await awayAt(40);
    await backWhile(async () => {
      phone.native.hear(41 * MIN);
      await phone.open(OTHER);
      phone.player.reach(3 * MIN);
    });
    expect(state()).toMatchObject({ bookId: OTHER, awaitingDecision: false });
    expect([minOf(phone.local()), drivePlace()]).toEqual([41, 41]);
    holdsNothing();
  });

  test('another book is opened while a newer answer is on its way: that answer does not take it away', async () => {
    await awayAt(40);
    const { native } = phone;
    const returned = native.returned.bind(native);
    vi.spyOn(native, 'returned').mockImplementationOnce(async (id) => {
      native.hear(41 * MIN);
      const newer = await returned(id);
      expect(newer?.place?.live?.playing).toBe(true);
      await phone.open(OTHER);
      return newer;
    });
    await phone.comeBack();
    await wait(3_000);
    expect(state().bookId).toBe(OTHER);
    expect([minOf(phone.local()), drivePlace()]).toEqual([41, 41]);
    holdsNothing();
  });

  test('accepted, and the page ends at once: also what native saved after the last save on screen is there', async () => {
    await awayAt(40);
    phone.native.waits.putHandoff = never;
    await backWhile(async () => {
      phone.player.reach(41 * MIN);
      await phone.ctx.controller.saveIfChanged();
      phone.native.hear((41 + 2 * S5) * MIN);
      expect(minOf(phone.local())).toBe(41);
    });
    holdsNothing();
    expect(minOf(phone.local())).toBe(41 + 2 * S5);
  });

  test('a part that can not be read is set aside once, however often it comes', async () => {
    await awayAt(40);
    phone.native.known = { record: { secret: 'x', updatedAt: new Date().toISOString() } as never, version: 'v9', heard: true };
    await backWhile(() => phone.native.hear(41 * MIN));
    holdsNothing();
    expect([...phone.kv.map.keys()].filter((k) => k.startsWith('unreadable/'))).toHaveLength(1);
  });

  test('a hand-off that native ignored does not count as one it has', async () => {
    await started();
    const gate = deferred();
    phone.native.waits.putHandoff = gate.promise;
    await phone.hear(15);
    phone.native.waits.takeBack = never;
    phone.native.restart();
    gate.resolve();
    await rest();
    expect([phone.native.ignored, minOf(phone.native.handoff!.record)]).toEqual([1, 10]);
    phone.kill();
    phone.native.waits.takeBack = undefined;
    nativeTo(12);
    phone.native.stop();
    await startAgain();
    expect(everywhere()).toEqual([12, 12, 12, 15]);
  });

  test('the headset starts the book meanwhile, with nothing loaded before: Bard takes hold of it', async () => {
    await awayAt(40);
    phone.native.stop();
    phone.native.restart();
    phone.player.calls.length = 0;
    await backWhile(() => nativeTo(41));
    expect(phone.player.calls.filter((c) => /load|pause|seek/.test(c))).toEqual([]);
    phone.player.reach(42 * MIN);
    phone.player.pause();
    await wait(1_000);
    expect(everywhere()).toEqual([42, 42, 42, null]);
  });

  test('a hand-off that comes while native owns the place changes nothing, and voids no choice', async () => {
    await awayAt(40);
    const { native } = phone;
    native.stop();
    const goTo = { partFileId: BOOK, partOffsetMs: 15 * MIN, bookPositionMs: 15 * MIN, n: 7 };
    native.handoff = { ...native.handoff!, goTo: { ...goTo, partFileId: native.handoff!.book.parts[0]!.fileId } };
    await native.putHandoff({ ...native.handoff, goTo: null });
    native.play();
    expect(phone.player.loaded!.offsetMs / MIN).toBe(15);
  });
});

describe('a move in two answers of one return', () => {
  /** Natively moved from 40 to the iPad's 90, and heard to 91. */
  async function moved(): Promise<void> {
    await started();
    await phone.leave();
    nativeTo(40);
    phone.native.stop();
    const from = phone.native.kept!;
    await wait(MIN);
    ipad(90);
    phone.native.known = { record: remoteRecord(drive)!, version: drive.appData(NAME)!.version, heard: false };
    phone.native.kept = null;
    phone.native.moved = { from, toMs: 90 * MIN, deviceName: 'iPad' };
    await wait(1_000);
    nativeTo(91);
  }

  test('moved once more: the bar has the new place, and Undo the first one', async () => {
    await moved();
    await backWhile(() => {
      phone.native.moved = { ...phone.native.moved!, toMs: 120 * MIN, deviceName: 'Mac' };
      phone.native.hear(120 * MIN);
    });
    expect(get(positionMove)).toMatchObject({ toMs: 120 * MIN, deviceName: 'Mac', previous: { partOffsetMs: 40 * MIN } });
    expect(everywhere()).toEqual([120, 120, expect.any(Number), 40]);
  });

  test('one without a place to go back to: closed, it does not come back either', async () => {
    await moved();
    phone.native.moved = { ...phone.native.moved!, from: null };
    await backWhile(() => {
      expect(get(positionMove)).toMatchObject({ toMs: 90 * MIN, previous: null });
      phone.ctx.services.dismissMove();
      phone.native.hear(92 * MIN);
    });
    expect(everywhere()).toEqual([92, 92, expect.any(Number), null]);
  });

  test.each([
    ['closed', 'the page goes on'],
    ['closed', 'the page ends'],
    ['closed', 'Bard is left'],
    ['used', 'the page goes on'],
  ])('the bar was %s: the same move does not bring it back, when %s', async (what, then) => {
    await moved();
    const gate = deferred();
    phone.native.waits.returned = gate.promise;
    await phone.comeBack();
    if (what === 'closed') phone.ctx.services.dismissMove();
    else void phone.ctx.services.undoMove();
    await rest();
    phone.native.hear(phone.player.loaded!.offsetMs + 5_000);
    if (then === 'the page ends') phone.kill();
    if (then === 'Bard is left') await phone.leave();
    delete phone.native.waits.returned;
    gate.resolve();
    if (then === 'the page ends') await startAgain();
    if (then === 'Bard is left') await phone.comeBack();
    await wait(3_000);
    phone.player.pause();
    await rest();
    holdsNothing();
    const place = (what === 'closed' ? 91 : 40) + S5;
    expect(everywhere()).toEqual([place, place, place, null]);
    expect(phone.kv.map.has(`moved/${BOOK}`)).toBe(false);
  });
});

test('a page that slept saves late: what was heard natively since stays', async () => {
  await started();
  await phone.ctx.controller.togglePlay();
  phone.player.reach(12 * MIN);
  phone.native.waits.mayWrite = never; // the save waits for the owner's word, and goes on without it
  void phone.ctx.controller.saveIfChanged();
  phone.native.freeze({ answers: true });
  phone.native.leaveScreen();
  vi.setSystemTime(Date.now() + 16_000);
  phone.native.hear(60 * MIN);
  phone.native.stop();
  vi.setSystemTime(Date.now() + 10 * MIN);
  delete phone.native.waits.mayWrite;
  phone.native.showAgain();
  phone.native.thaw();
  await wait(6_000);
  expect(everywhere()).toEqual([60, 60, 60, null]);
});

test('the page is ended at any moment of a return with something newer in it: nothing is lost', async () => {
  for (let ms = 0; ms <= 130; ms += 5) {
    drive = new FakeDrive();
    phone = new Phone();
    await followedIpad('the iPad 3 h ahead');
    await phone.leave();
    await wait(1_000);
    nativeTo(40);
    phone.native.latencyMs = 10;
    phone.native.showAgain();
    for (let t = 0; t < ms; t++) {
      if (t === 15) phone.native.hear((40 + S5) * MIN);
      if (t === 30) phone.native.hear((40 + 2 * S5) * MIN);
      await vi.advanceTimersByTimeAsync(1);
      if (t % 5 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    phone.kill();
    phone.native.latencyMs = 0;
    const heard = phone.player.loaded!.offsetMs / MIN;
    phone.native.stop();
    phone.native.restart();
    await wait(1_000);
    phone.native.play();
    expect([ms, phone.player.loaded!.offsetMs / MIN]).toEqual([ms, heard]);
    phone.native.hear(50 * MIN);
    phone.native.stop();
    await startAgain();
    expect([ms, ...everywhere()]).toEqual([ms, 50, 50, 50, null]);
    expect(phone.native.trespasses).toEqual([]);
    phone.kill();
  }
}, 20_000); // 27 lives of a phone: a slow machine needs more than the usual 5 s

describe('the native part goes on with another book by itself', () => {
  const placeOf = (id: string): number => minOf(phone.kv.map.get(`progress/${id}`) as ProgressRecord);
  const shelved = () => phone.native.shelf.map((b) => [b.handoff!.book.id, minOf(b.handoff!.record as never)]);

  /** The first book to minute 12, then the other one, which plays on with Bard away. */
  async function twoBooks(): Promise<void> {
    await phone.boot();
    await phone.open();
    await phone.hear(12);
    await phone.open(OTHER);
    await phone.hear(15);
    expect(shelved()).toEqual([[BOOK, 12]]);
    await phone.leave();
    await wait(1_000);
    phone.native.play();
    phone.native.hear(30 * MIN);
  }

  test('both places come back, and the last book is the open one', async () => {
    await twoBooks();
    phone.native.goOnWith(BOOK, 12 * MIN, 20 * MIN);
    await phone.comeBack();
    expect([placeOf(OTHER), placeOf(BOOK)]).toEqual([30, 20]);
    expect(state()).toMatchObject({ bookId: BOOK, bookMs: 20 * MIN, playing: false });
    await wait(3_000);
    expect(shelved()).toEqual([[OTHER, 30]]);
    expect(drivePlace()).toBe(20);
    expect(minOf(JSON.parse(drive.appData(`progress/${OTHER}.json`)!.text))).toBe(30);
    expect(phone.native.trespasses).toEqual([]);
    // And the first one again, from the list: nothing is asked, and nothing was lost.
    expect((await phone.open(OTHER)).kind).toBe('ok');
    expect(state().bookMs).toBe(30 * MIN);
  });

  test('while it plays, the page goes along with it', async () => {
    await twoBooks();
    phone.native.goOnWith(BOOK, 12 * MIN, 20 * MIN, 'playing');
    await phone.comeBack();
    expect(state()).toMatchObject({ bookId: BOOK, playing: true });
    expect([placeOf(OTHER), placeOf(BOOK)]).toEqual([30, 20]);
  });

  test('a page that starts anew gets both too, and again when its answer got lost', async () => {
    await twoBooks();
    phone.native.goOnWith(BOOK, 12 * MIN, 20 * MIN);
    phone.kill();
    phone.native.lostAnswers = 1;
    phone.native.showAgain();
    await phone.boot();
    await wait(5_000);
    expect([placeOf(OTHER), placeOf(BOOK)]).toEqual([30, 20]);
    expect(get(positionMove)).toBeNull();
  });

  test('what becomes of a book here goes there too', async () => {
    await twoBooks();
    await phone.comeBack();
    await phone.ctx.sync.forget(BOOK);
    await wait(1_000);
    expect(shelved()).toEqual([]);
  });
});

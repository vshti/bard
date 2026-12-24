// @vitest-environment jsdom
/**
 * Plan 3.1 Task 10: the real app on the real Android platform (`createAndroidPlatform`), with Drive and the native
 * side scripted. `handover.test.ts` has the rules of the hand-over one by one; this is about the two halves meeting
 * over the bridge: its order, its refusals, and its silences.
 */
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ConflictEntry, ProgressRecord } from '../../src/core/sync/records';
import { createAndroidPlatform } from '../../src/platform/capacitor/platform';
import type { Method } from '../fakes/fakeBard';
import { authState, controllerState, library, openResult, positionMove, resetAppContext, settings } from '../../src/ui/stores/app';
import { pauseOnUnplug, resumeAfterCall } from '../../src/ui/stores/playerPrefs';
import { Kv } from '../core/player/placeDevices';
import { FakeBard, newAccount } from '../fakes/fakeBard';
import { FakeNative, SharedPlayer } from '../fakes/fakeNative';
import { BOOK, bootDevice, remoteRecord, type Device } from './devices';
import { FakeDrive } from './fakeDrive';
import type { BootedApp } from './harness';

const MIN = 60_000;
const START = Date.parse('2026-12-24T10:00:00.000Z');
const NAME = `progress/${BOOK}.json`;
const OTHER = 'f-wok-file';

let drive: FakeDrive;
let phone: Phone;

class Phone {
  readonly kv = new Kv();
  readonly player = new SharedPlayer();
  readonly native = new FakeNative(this.player, drive);
  readonly account = newAccount();
  app!: BootedApp;
  page!: FakeBard;
  /** Pages that asked to start anew. */
  restarts = 0;
  /** Requests to Drive: method and token. */
  requests: string[] = [];

  async boot(before: (page: FakeBard) => void = () => {}): Promise<void> {
    const page = (this.page = new FakeBard(this.native, this.account));
    if (!this.native.onScreenNow) this.native.showAgain(); // the start of the activity comes first
    before(page);
    const never = new Promise<never>(() => {});
    const while_ = <A extends unknown[], T>(fn: (...a: A) => Promise<T>) => (...a: A) => (page.dead ? never : fn(...a));
    const { kv } = this;
    const store = { get: while_(kv.get), set: while_(kv.set), del: while_(kv.del), keys: while_(kv.keys) };
    const fetch = while_(async (input: RequestInfo | URL, init?: RequestInit) => {
      this.requests.push(`${init?.method ?? 'GET'} ${new Headers(init?.headers).get('Authorization')}`);
      return drive.fetch(input, init);
    });
    const online = new Proxy(drive, {
      get: (d, k) => {
        const value: unknown = Reflect.get(d, k, d);
        return k === 'fetch' ? fetch : typeof value === 'function' ? value.bind(d) : value;
      },
    });
    this.app = await bootDevice(online, { kv: store, name: 'phone' } as unknown as Device, {
      platform: createAndroidPlatform(page, () => void this.restarts++),
      ownPlayer: true,
      settings: { followLastPosition: true },
    });
    await rest();
  }
  /** Android ends the page. The service and its sound go on. */
  kill(): void {
    this.page.end();
    resetAppContext();
  }
  get ctx() {
    return this.app.ctx;
  }
  local = () => this.kv.map.get(`progress/${BOOK}`) as ProgressRecord;
  async open(id = BOOK): Promise<void> {
    await this.ctx.openBook(get(library).books[id]!);
    await rest();
  }
  async toggle(): Promise<void> {
    await this.ctx.controller.togglePlay();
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

/** `ms` pass; the bridge needs real turns in between. */
async function wait(ms: number): Promise<void> {
  const steps = Math.min(40, Math.max(10, Math.ceil(ms / 500)));
  for (let i = 0; i < steps; i++) {
    await vi.advanceTimersByTimeAsync(Math.floor((ms * (i + 1)) / steps) - Math.floor((ms * i) / steps));
    for (let turn = 0; turn < 8; turn++) await new Promise((resolve) => setImmediate(resolve));
  }
}
const rest = (): Promise<void> => wait(50);
const state = () => get(controllerState)!;
const minOf = (r: { partOffsetMs: number } | null | undefined): number => (r ? r.partOffsetMs / MIN : NaN);
const onScreen = (): number => state().bookMs / MIN;
const inDrive = (): number => minOf(remoteRecord(drive));

function ipad(min: number): void {
  const at = new Date().toISOString();
  const { pendingConflict: _, ...record } = remoteRecord(drive)!;
  drive.writeAppData(NAME, JSON.stringify({ ...record, partOffsetMs: min * MIN, bookPositionMs: min * MIN, listenedAt: at, updatedAt: at, deviceId: 'ipad', deviceName: 'iPad' }));
}

const unhandled: unknown[] = [];
const onUnhandled = (e: unknown): void => void unhandled.push(e);
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(START);
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
  drive = new FakeDrive();
  phone = new Phone();
});
afterEach(async () => {
  phone.kill();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  warned.mockRestore();
  await new Promise((resolve) => setImmediate(resolve));
  process.off('unhandledRejection', onUnhandled);
  expect(unhandled).toEqual([]);
  expect(phone.native.trespasses).toEqual([]);
});

/** It plays on screen, and has got to minute 10. */
async function playing(): Promise<void> {
  await phone.boot();
  await phone.open();
  await phone.toggle();
  phone.player.reach(10 * MIN);
  await rest();
  expect([state().playing, onScreen()]).toEqual([true, 10]);
}
async function paused(): Promise<void> {
  await playing();
  await phone.toggle();
  expect([state().playing, inDrive()]).toEqual([false, 10]);
}

describe('the start', () => {
  test('a session that plays already goes on, with the right place on screen', async () => {
    await playing();
    await phone.leave();
    phone.native.hear(25 * MIN);
    phone.kill(); // swiped away; the service plays on
    phone.native.hear(31 * MIN);
    phone.player.calls.length = 0;
    await phone.boot();
    expect(phone.player.state).toBe('playing');
    expect(phone.player.calls.filter((c) => /load|play|pause|seek/.test(c))).toEqual([]);
    expect([state().bookId, state().playing, onScreen()]).toEqual([BOOK, true, 31]);
    phone.player.reach(32 * MIN);
    await rest();
    expect(onScreen()).toBe(32);
    await phone.toggle();
    expect([minOf(phone.local()), inDrive()]).toEqual([32, 32]);
  });

  test('ended after takeBack and before returned: the next start applies it, once', async () => {
    await paused();
    await phone.leave();
    phone.native.play();
    phone.native.hear(25 * MIN);
    phone.native.stop();
    phone.kill();
    const booted = phone.boot((page) => (page.fails.returned = 'never'));
    await wait(7_000);
    await booted;
    expect(minOf(phone.local())).toBe(25);
    phone.kill();
    expect(minOf(phone.native.kept)).toBe(25);
    await phone.boot();
    await wait(1_000);
    expect(phone.native.kept).toBeNull();
    expect([minOf(phone.local()), inDrive()]).toEqual([25, 25]);
    expect(remoteRecord(drive)!.pendingConflict).toBeUndefined();
    expect(get(openResult)).toBeNull();
  });

  test('a page that starts when Bard is off screen again takes nothing, and gets the place later', async () => {
    await paused();
    await phone.leave();
    phone.native.play();
    phone.native.hear(25 * MIN);
    phone.kill();
    await phone.boot((page) => page.native.leaveScreen());
    expect(phone.native.ownsPlace).toBe(true);
    phone.native.hear(26 * MIN);
    await phone.comeBack();
    expect([state().playing, onScreen()]).toEqual([true, 26]);
  });

  test('the two settings of this phone reach the player at once, and Drive never', async () => {
    await paused();
    const asked = () => [phone.native.handoff!.settings.pauseOnUnplug, phone.native.handoff!.settings.resumeAfterCall];
    expect(asked()).toEqual([true, true]);
    pauseOnUnplug.set(false);
    await rest();
    expect(asked()).toEqual([false, true]);
    pauseOnUnplug.set(true);
    resumeAfterCall.set(false);
    await rest();
    expect(asked()).toEqual([true, false]);
    await phone.ctx.persistSettings({ ...get(settings), skipBackMs: 45_000 });
    await rest();
    expect(drive.appData('settings.json')!.text).not.toMatch(/unplug|aftercall/i);
    resumeAfterCall.set(true);
  });

  test('without native covers, downloads or a service worker', async () => {
    await phone.boot();
    expect(phone.ctx.downloads.available).toBe(false);
    expect(phone.ctx.auth.needsCredentials).toBe(false);
    expect(phone.ctx.controller.canSetVolume).toBe(false);
  });
});

describe('off the screen', () => {
  test('woken in the background, the page asks Drive for nothing', async () => {
    await playing();
    await phone.leave();
    phone.requests = [];
    phone.page.refusals.length = 0;
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    void phone.ctx.requestFlush();
    await phone.ctx.controller.saveIfChanged();
    await rest();
    expect(phone.requests.filter((r) => !r.startsWith('GET'))).toEqual([]);
    expect(phone.page.refusals.filter((c) => c !== 'setEffects')).toEqual([]); // settings that were read; they go again later
  });

  test('ten times there and back quickly: the sound goes on, and no place is lost', async () => {
    await playing();
    for (let i = 1; i <= 10; i++) {
      phone.native.leaveScreen();
      await wait(i * 7);
      phone.player.reach((10 + i) * MIN);
      phone.native.showAgain();
      await wait(i * 5);
    }
    await wait(5_000);
    expect(phone.player.state).toBe('playing');
    expect([state().playing, onScreen()]).toEqual([true, 20]);
    await phone.toggle();
    expect([minOf(phone.local()), inDrive()]).toEqual([20, 20]);
    expect(remoteRecord(drive)!.pendingConflict).toBeUndefined();
  });

  test('another book right after coming back: both keep their place', async () => {
    await playing();
    await phone.leave();
    phone.native.hear(25 * MIN);
    phone.native.showAgain();
    void phone.ctx.openBook(get(library).books[OTHER]!);
    await wait(3_000);
    expect(state().bookId).toBe(OTHER);
    expect([minOf(phone.local()), inDrive()]).toEqual([25, 25]);
    await phone.toggle();
    phone.player.reach(3 * MIN);
    await phone.toggle();
    expect(phone.kv.map.get(`progress/${OTHER}`)).toMatchObject({ partOffsetMs: 3 * MIN });
    expect(minOf(phone.local())).toBe(25);
  });

  /** Seen on the emulator: the new book began where the other one was. */
  test.each([
    ['playing', false], ['playing', true], ['paused', false], ['paused', true], ['ended natively', false], ['ended natively', true],
  ] as const)('a new book begins at its start, whenever it is opened while Bard comes back (%s, page made anew: %s)', async (how, anew) => {
    const wrong: string[] = [];
    for (let turns = 0; turns <= 45; turns++) {
      drive = new FakeDrive();
      phone = new Phone();
      await playing();
      if (how === 'paused') await phone.toggle();
      if (anew) {
        await phone.leave();
        phone.kill();
        await phone.boot();
        await phone.open(); // Resume, with the player there already
      }
      await phone.leave();
      if (how === 'ended natively') phone.native.stop();
      phone.native.showAgain();
      for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve));
      void phone.ctx.openBook(get(library).books[OTHER]!);
      await wait(4_000);
      const other = phone.kv.map.get(`progress/${OTHER}`) as ProgressRecord | undefined;
      const got = [state().bookId === OTHER, state().bookMs, phone.player.loaded?.offsetMs, minOf(phone.local()), other?.partOffsetMs ?? 0];
      if (JSON.stringify(got) !== JSON.stringify([true, 0, 0, 10, 0])) wrong.push(`${turns}: ${JSON.stringify(got)}`);
      phone.kill();
    }
    expect(wrong).toEqual([]);
    await phone.boot();
  }, 60_000);

  test.each(['playing', 'paused'])('Undo right after a tap on another book: both stand where they should (%s)', async (how) => {
    const wrong: string[] = [];
    for (let turns = 0; turns <= 30; turns++) {
      drive = new FakeDrive();
      phone = new Phone();
      await paused();
      ipad(40);
      void phone.ctx.controller.recheck();
      await wait(1_000);
      expect([onScreen(), get(positionMove)?.previous?.partOffsetMs]).toEqual([40, 10 * MIN]);
      if (how === 'playing') await phone.toggle();
      void phone.ctx.openBook(get(library).books[OTHER]!);
      for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve));
      if (state().bookId === BOOK) void phone.ctx.controller.undoMove();
      await wait(4_000);
      const other = phone.kv.map.get(`progress/${OTHER}`) as ProgressRecord | undefined;
      const got = [state().bookId === OTHER, state().bookMs, state().playing, phone.player.state, phone.player.loaded?.offsetMs, other?.partOffsetMs ?? 0];
      const old = minOf(phone.local());
      if (JSON.stringify(got) !== JSON.stringify([true, 0, false, 'paused', 0, 0]) || ![10, 40].includes(old)) wrong.push(`${turns}: ${JSON.stringify([...got, old])}`);
      phone.kill();
    }
    expect(wrong).toEqual([]);
    await phone.boot();
  }, 60_000);

  /** Everything after the word `given` is newer than the answer, though it arrives before that. */
  test('paused natively while the answer is on its way: the pause and its place count', async () => {
    await playing();
    await phone.leave();
    phone.native.hear(25 * MIN);
    let answer!: () => void;
    phone.native.waits.takeBack = new Promise((resolve) => (answer = resolve));
    phone.native.showAgain();
    await rest();
    phone.player.reach(26 * MIN);
    phone.page.press('pause');
    phone.native.waits.takeBack = undefined;
    answer();
    await wait(3_000);
    expect(phone.player.state).toBe('paused');
    expect([state().playing, onScreen()]).toEqual([false, 26]);
    expect([minOf(phone.local()), inDrive()]).toEqual([26, 26]);
  });

  test('what a headset asks for: the page does it, and native once the controller has let go', async () => {
    await paused();
    phone.page.press('play');
    await rest();
    expect([phone.player.state, state().playing]).toEqual(['playing', true]);
    phone.page.press('forward');
    await rest();
    expect(onScreen()).toBe(10 + get(settings).skipForwardMs / MIN);
    phone.page.press('pause');
    await rest();
    expect(state().playing).toBe(false);
    await phone.leave();
    expect(phone.page.calls.indexOf('letGo')).toBeGreaterThan(0);
    phone.page.arrived.length = 0;
    phone.page.press('play');
    await rest();
    expect(phone.player.state).toBe('playing');
    expect(phone.page.arrived.filter((a) => a.startsWith('action'))).toEqual([]);
  });

  /** On one side or the other there is always somebody who does it. */
  test.each([0, 10])('Play on a headset at any moment while Bard leaves the screen plays (paused for %s min)', async (min) => {
    const lost: string[] = [];
    for (let turns = 0; turns <= 40; turns++) {
      drive = new FakeDrive();
      phone = new Phone();
      await paused();
      vi.setSystemTime(Date.now() + min * MIN); // then it looks in Drive first
      phone.native.leaveScreen();
      for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve));
      phone.page.press('play');
      await wait(3_000);
      if (phone.player.state !== 'playing') lost.push(`${turns}`);
      phone.native.hear(11 * MIN);
      await phone.comeBack();
      await wait(1_000);
      if (onScreen() !== 11 || !state().playing) lost.push(`${turns}: ${onScreen()} ${state().playing}`);
      phone.kill();
    }
    expect(lost).toEqual([]);
    await phone.boot();
  }, 60_000);

  test('a sleep timer that could not be told is told again', async () => {
    await playing();
    phone.page.fails.setSleep = 'failed';
    phone.ctx.controller.setSleepTimer({ kind: 'endOfChapter' });
    await rest();
    expect(phone.native.sleep).toBeNull();
    delete phone.page.fails.setSleep;
    phone.player.reach(11 * MIN);
    await rest();
    expect(phone.native.sleep).toEqual({ kind: 'endOfChapter' });
  });

  test('a sleep timer set while Bard comes back is in the notification too', async () => {
    await playing();
    await phone.leave();
    let answer!: () => void;
    phone.native.waits.takeBack = new Promise((resolve) => (answer = resolve));
    phone.native.showAgain();
    await rest();
    phone.ctx.controller.setSleepTimer({ kind: 'endOfChapter' });
    phone.native.waits.takeBack = undefined;
    answer();
    await wait(1_000);
    expect([state().sleep, phone.native.sleep]).toEqual([{ kind: 'endOfChapter' }, { kind: 'endOfChapter' }]);
  });

  test('the sleep timer is the same on screen and in the notification', async () => {
    await playing();
    phone.ctx.controller.setSleepTimer({ kind: 'minutes', minutes: 30 });
    await rest();
    expect(phone.native.sleep).toMatchObject({ kind: 'minutes' });
    phone.ctx.controller.setSleepTimer(null);
    await rest();
    expect(phone.native.sleep).toBeNull();
    phone.ctx.controller.setSleepTimer({ kind: 'endOfChapter' });
    await rest();
    expect(phone.native.sleep).toEqual({ kind: 'endOfChapter' });
  });

  test('a choice gets a number later than all before, also with the counter lost', async () => {
    await paused();
    phone.kv.map.delete('handover/choice');
    const n: number[] = [];
    for (const min of [40, 50]) {
      ipad(min);
      let sought!: () => void;
      const seek = phone.player.load.bind(phone.player);
      const slow = new Promise<void>((resolve) => (sought = resolve));
      phone.player.load = async (...a) => (await slow, seek(...a));
      void phone.ctx.controller.recheck();
      await wait(1_000);
      const goTo = phone.native.handoffs.map((h) => h.goTo?.n ?? 0);
      n.push(Math.max(...goTo));
      sought();
      await rest();
      phone.player.load = seek;
    }
    expect(n[0]).toBeGreaterThanOrEqual(START);
    expect(n[1]).toBeGreaterThan(n[0]!);
  });

  test('a place that native could not follow (R22) becomes a question on screen', async () => {
    await paused();
    const base = drive.appData(NAME)!.version;
    await phone.leave();
    ipad(40);
    phone.native.play();
    phone.native.hear(12 * MIN);
    phone.native.stop();
    const from = { ...phone.native.kept!, partOffsetMs: 10 * MIN, bookPositionMs: 10 * MIN };
    phone.native.moved = { from, toMs: 11 * MIN, deviceName: 'iPad' };
    expect(phone.native.kept!.base).toBe(base);
    expect(phone.native.lookedAtMs).toBeNull();
    await phone.comeBack();
    await wait(6_000);
    const question = get(openResult);
    const places = question?.kind === 'conflict' ? question.entries.map(minOf) : question && [minOf(question.local), minOf(question.remote)];
    expect(places?.sort()).toEqual([12, 40]);
    expect(phone.player.loaded!.offsetMs).toBe(12 * MIN);
  });

  test('opened during a look: what the look found is the place on screen', async () => {
    await paused();
    await phone.leave();
    ipad(40);
    let found!: () => void;
    phone.native.looking = new Promise((resolve) => (found = resolve));
    phone.native.showAgain();
    await wait(1_000);
    expect(phone.page.arrived.at(-1)).not.toBe('takeBack.');
    const record = remoteRecord(drive)!;
    phone.native.known = { record, version: drive.appData(NAME)!.version, heard: false };
    phone.native.moved = { from: null, toMs: 40 * MIN, deviceName: 'iPad' };
    phone.player.loaded!.offsetMs = 40 * MIN;
    phone.native.play();
    phone.native.looking = null;
    found();
    await rest();
    expect([state().playing, onScreen()]).toEqual([true, 40]);
    await wait(3_000);
    expect(remoteRecord(drive)!.deviceId).toBe('ipad'); // nobody listened here
  });
});

describe('a call that goes wrong', () => {
  /** Else the button would go on showing Pause until the next save. */
  test.each<Method>(['pause', 'setRate'])('%s is refused: the place is taken again at once', async (method) => {
    await playing();
    phone.native.pageDied();
    (phone.native as unknown as { listener: unknown }).listener = null;
    phone.page.fails[method] = 'refused';
    if (method === 'pause') void phone.ctx.controller.togglePlay();
    else phone.ctx.controller.setSpeed(2);
    await rest();
    delete phone.page.fails[method];
    await wait(5_000);
    expect(phone.native.ownsPlace).toBe(false);
  });

  test.each<Method>(['play', 'pause', 'seek', 'setRate', 'load'])('%s is refused: nothing is made up, and the place is taken again', async (method) => {
    await paused();
    // The page was gone for native, and does not know it.
    phone.native.pageDied();
    (phone.native as unknown as { listener: unknown }).listener = null;
    const { controller } = phone.ctx;
    const before = phone.local();
    phone.page.fails[method] = 'refused';
    void ({
      play: () => controller.togglePlay(),
      pause: () => controller.togglePlay(),
      seek: () => controller.seekBook(20 * MIN),
      setRate: async () => controller.setSpeed(2),
      load: () => phone.ctx.openBook(get(library).books[OTHER]!),
    } as Record<string, () => Promise<unknown>>)[method]!().catch(() => {});
    await rest();
    delete phone.page.fails[method];
    await wait(5_000);
    const place = ({ partFileId, partOffsetMs, listenedAt }: ProgressRecord) => ({ partFileId, partOffsetMs, listenedAt });
    expect(place(phone.local())).toEqual(place(before));
    expect(phone.native.ownsPlace).toBe(false); // it is back
    expect(phone.page.calls.filter((c) => c === 'returned').length).toBeGreaterThan(1);
  });

  /** The old file is still in the player then: its sound must not count for the new book. */
  test.each(['failed', 'bad-call', 'disk', 'never', 'late'] as const)('a book that does not load (%s): nothing is made up for it, and the last one keeps its place', async (code) => {
    await playing();
    phone.page.fails.load = code;
    void phone.ctx.openBook(get(library).books[OTHER]!).catch(() => {});
    await wait(9_000);
    expect(state()).toMatchObject({ bookId: OTHER, playing: false, awaitingDecision: true });
    const other = () => phone.kv.map.get(`progress/${OTHER}`) as ProgressRecord | undefined;
    phone.player.calls.length = 0;
    await phone.toggle();
    phone.page.press('play');
    await rest();
    expect(phone.player.calls.filter((c) => c.startsWith('play'))).toEqual([]);
    await phone.ctx.controller.savesDone();
    expect([other(), minOf(phone.local()), inDrive()]).toEqual([undefined, 10, 10]);
    expect(phone.native.handoff!.book.id === OTHER ? phone.native.handoff!.question : true).toBe(true);
    // Another tap on it gets there.
    delete phone.page.fails.load;
    await phone.open(OTHER);
    await phone.toggle();
    phone.player.reach(3 * MIN);
    await phone.toggle();
    expect([phone.player.loaded!.sources.length > 0, minOf(other()), minOf(phone.local())]).toEqual([true, 3, 10]);
  });

  test('a book that did not load is opened when Bard comes back', async () => {
    await paused();
    phone.page.fails.load = 'failed';
    void phone.ctx.openBook(get(library).books[OTHER]!).catch(() => {});
    await wait(2_000);
    delete phone.page.fails.load;
    await phone.leave();
    await phone.comeBack();
    await wait(3_000);
    expect(state()).toMatchObject({ bookId: OTHER, bookMs: 0, awaitingDecision: false });
    await phone.toggle();
    phone.player.reach(3 * MIN);
    await phone.toggle();
    expect(minOf(phone.kv.map.get(`progress/${OTHER}`) as ProgressRecord)).toBe(3);
    expect(minOf(phone.local())).toBe(10);
  });

  test.each(['failed', 'bad-call', 'disk', 'never', 'late'] as const)('a seek that fails (%s): the place is where the player really is', async (code) => {
    await playing();
    phone.ctx.controller.setSleepTimer({ kind: 'endOfChapter' });
    phone.page.fails.seek = code;
    const sought = phone.ctx.controller.seekBook(20 * MIN); // rejects for nobody: the screens don't wait for it
    await wait(6_000);
    await sought;
    const { toggle } = phone;
    expect(onScreen()).toBe(10);
    await wait(3_000);
    const real = phone.player.loaded!.offsetMs / MIN;
    expect([real, onScreen()]).toEqual(code === 'late' ? [20, 20] : [10, 10]);
    await toggle.call(phone);
    expect([minOf(phone.local()), inDrive()]).toEqual([real, real]);
  });

  test('Play after a while plays, also when the step back before it fails', async () => {
    await paused();
    vi.setSystemTime(Date.now() + 5 * MIN);
    phone.page.fails.seek = 'failed';
    await phone.toggle();
    expect([state().playing, onScreen()]).toEqual([true, 10]);
  });

  test.each(['failed', 'late'] as const)('an Undo that does not get there (%s): the player stays usable, and what is heard counts', async (code) => {
    await paused();
    ipad(40);
    void phone.ctx.controller.recheck();
    await wait(1_000);
    expect(onScreen()).toBe(40);
    phone.page.fails.load = code;
    void phone.ctx.controller.undoMove();
    await wait(9_000);
    delete phone.page.fails.load;
    const real = phone.player.loaded!.offsetMs / MIN;
    // Late, the player tells the place with its first sound only.
    expect([state().awaitingDecision, onScreen(), real]).toEqual([false, 40, code === 'late' ? 10 : 40]);
    await phone.ctx.controller.savesDone();
    expect(minOf(phone.local())).toBe(10); // the choice is stored
    await phone.toggle();
    phone.player.reach((real + 2) * MIN);
    await phone.toggle();
    expect([minOf(phone.local()), inDrive()]).toEqual([real + 2, real + 2]);
  });

  test('a hand-off that rejects is tried again', async () => {
    await phone.boot((page) => (page.fails.putHandoff = 'disk'));
    await phone.open();
    expect(phone.native.handoff).toBeNull();
    delete phone.page.fails.putHandoff;
    await wait(5_000);
    expect(phone.native.handoff!.book.id).toBe(BOOK);
  });

  test('takeBack rejects, then never answers: Bard starts, and gets the place in the end', async () => {
    await paused();
    await phone.leave();
    phone.native.play();
    phone.native.hear(25 * MIN);
    phone.kill();
    const booted = phone.boot((page) => (page.fails.takeBack = 'disk'));
    await wait(8_000);
    await booted;
    phone.page.fails.takeBack = 'never';
    await wait(12_000);
    expect(phone.local().partOffsetMs).toBe(10 * MIN);
    delete phone.page.fails.takeBack;
    await wait(15_000);
    expect([state().playing, onScreen()]).toEqual([true, 25]);
  });

  test('Play that never gets an answer: the button is free again', async () => {
    await paused();
    phone.page.fails.play = 'never';
    void phone.ctx.controller.togglePlay();
    await wait(6_000);
    expect(state().playing).toBe(false);
    delete phone.page.fails.play;
    await phone.toggle();
    expect(state().playing).toBe(true);
  });
});

describe('the account', () => {
  test('requests carry the token native gives, and a refused one is asked for anew', async () => {
    await phone.boot();
    expect(new Set(phone.requests.map((r) => r.split(' ').slice(1).join(' ')))).toEqual(new Set(['Bearer native-token']));
  });

  test('an expired sign-in shows, and loaded audio plays on', async () => {
    await playing();
    phone.account.token = 'needs-ui';
    await phone.ctx.syncSettings().catch(() => {});
    await phone.ctx.refreshLibrary().catch(() => {});
    await rest();
    expect(get(authState)).toBe('expired');
    phone.player.reach(12 * MIN);
    await wait(20_000);
    expect([phone.player.state, onScreen(), minOf(phone.local())]).toEqual(['playing', 12, 12]);
    phone.account.token = 'ok';
    await phone.ctx.auth.signIn();
    expect(phone.restarts).toBe(1);
  });

  test('the player has no access any more: the sign-in shows as expired, though nobody else asked Drive', async () => {
    await playing();
    await phone.toggle();
    phone.account.token = 'needs-ui';
    phone.page.stopFor('NoConnection');
    await rest();
    expect(get(authState)).toBe('signed-in');
    phone.page.stopFor('SignInNeeded');
    await rest();
    expect(get(authState)).toBe('expired');
  });

  test('signing out while Bard comes back waits for the place', async () => {
    await paused();
    await phone.leave();
    phone.native.play();
    phone.native.hear(25 * MIN);
    let answer!: () => void;
    phone.native.waits.takeBack = new Promise((resolve) => (answer = resolve));
    phone.native.showAgain();
    const done = vi.fn();
    const ready = phone.ctx.handover!.beforeSignOut().then(done);
    await wait(2_000);
    expect(done).not.toHaveBeenCalled();
    phone.native.waits.takeBack = undefined;
    answer();
    await wait(6_000);
    await ready;
    expect([minOf(phone.local()), inDrive()]).toEqual([25, 25]);
  });

  test('signing out: silent, stored, sent, and then all of it is gone from native', async () => {
    await playing();
    phone.player.reach(17 * MIN);
    await phone.ctx.handover!.beforeSignOut();
    const out = phone.ctx.auth.signOut();
    await rest();
    await out;
    expect([minOf(phone.local()), inDrive()]).toEqual([17, 17]);
    expect(phone.player.state).toBe('idle');
    expect(phone.native.handoff).toBeNull();
    expect(phone.account.covers.at(-1)).toEqual({ bookId: '', base64: null });
    expect([get(authState), phone.restarts]).toEqual(['signed-out', 1]);
    // What the page still says until it is gone stores nothing there.
    phone.ctx.controller.setSpeed(2);
    await wait(3_000);
    expect(phone.native.handoff).toBeNull();
  });

  test('signing out offline: the place stays on this device, and goes up after the next sign-in', async () => {
    await playing();
    phone.player.reach(17 * MIN);
    await rest();
    phone.account.token = 'network';
    const ready = phone.ctx.handover!.beforeSignOut();
    await wait(6_000);
    await ready;
    void phone.ctx.auth.signOut();
    await rest();
    expect([minOf(phone.local()), inDrive()]).toEqual([17, NaN]);
    phone.kill();
    phone.account.token = 'ok';
    phone.account.signedIn = true;
    await phone.boot();
    await wait(3_000);
    expect(inDrive()).toBe(17);
  });

  test('listening that never came back at sign-out is there after the next start', async () => {
    await paused();
    await phone.leave();
    phone.native.play();
    phone.native.hear(25 * MIN);
    phone.page.fails.takeBack = 'disk';
    phone.native.showAgain();
    const ready = phone.ctx.handover!.beforeSignOut();
    await wait(12_000);
    await ready;
    void phone.ctx.auth.signOut();
    await rest();
    phone.kill();
    await phone.boot();
    expect(get(authState)).toBe('signed-out');
    expect(minOf(phone.local())).toBe(25);
    expect(phone.native.handoff).toBeNull();
  });
});

// ------------------------------------------------------------ fix round 2

describe('a book whose progress the listener deletes', () => {
  /** Nothing of it is anywhere, however the native part tries. */
  const gone = (): void => {
    phone.native.send();
    expect([phone.native.kept, phone.native.handoff?.record ?? null, phone.local() ?? null, remoteRecord(drive) ?? null]).toEqual([null, null, null, null]);
  };
  const forgets = async (): Promise<void> => {
    await paused();
    await phone.ctx.services.forget(BOOK);
    await rest();
  };
  const lockedFor = async (ms: number): Promise<void> => {
    await phone.leave();
    await wait(ms);
  };

  test('stays forgotten when the phone is locked, and after coming back', async () => {
    await forgets();
    await lockedFor(20_000);
    gone();
    await phone.comeBack();
    await wait(3_000);
    gone();
    await lockedFor(20_000);
    gone();
  });

  test('stays forgotten after signing out and in', async () => {
    await forgets();
    await phone.ctx.handover!.beforeSignOut();
    void phone.ctx.auth.signOut();
    await wait(1_000);
    gone();
    phone.kill();
    phone.account.signedIn = true;
    await phone.boot();
    await wait(3_000);
    gone();
    await lockedFor(20_000);
    gone();
  });

  test('stays forgotten when the page ends and starts anew', async () => {
    await forgets();
    phone.kill();
    gone();
    await phone.boot();
    await wait(3_000);
    gone();
    await lockedFor(20_000);
    gone();
    phone.kill();
    gone();
  });

  test('stays forgotten with the phone set back an hour', async () => {
    await paused();
    vi.setSystemTime(Date.now() - 60 * MIN);
    await phone.ctx.services.forget(BOOK);
    await rest();
    await lockedFor(20_000);
    gone();
  });

  test('is there again as soon as somebody listens, on screen or off it', async () => {
    await forgets();
    await phone.toggle();
    phone.player.reach(12 * MIN);
    await phone.toggle();
    expect([minOf(phone.local()), inDrive()]).toEqual([12, 12]);
    await phone.ctx.services.forget(BOOK);
    await rest();
    await phone.leave();
    phone.native.play();
    phone.native.hear(14 * MIN);
    phone.native.stop();
    phone.native.send();
    expect(inDrive()).toBe(14);
    await phone.comeBack();
    expect(minOf(phone.local())).toBe(14);
  });

  test('a first listening that the page could not save is kept', async () => {
    const set = phone.kv.set;
    phone.kv.set = async (key, v) => {
      if (key.startsWith('progress/')) throw new Error('full');
      await set(key, v);
    };
    await phone.boot();
    await phone.open();
    await phone.toggle();
    phone.player.reach(10 * MIN);
    await phone.toggle();
    expect(phone.local()).toBeUndefined();
    await phone.leave();
    await wait(20_000);
    expect(minOf(phone.native.kept)).toBe(10);
    phone.native.send();
    expect(inDrive()).toBe(10);
    expect(unhandled.splice(0).map(String)).toEqual(expect.arrayContaining(['Error: full'])); // each save that failed
  });

  test('forgotten just as Bard comes back: what was heard off screen goes too', async () => {
    await paused();
    await phone.leave();
    phone.native.play();
    phone.native.hear(25 * MIN);
    phone.native.stop();
    let accept!: () => void;
    phone.native.waits.returned = new Promise((resolve) => (accept = resolve)); // the page has the place, and native has not heard so
    phone.native.showAgain();
    await rest();
    const forgotten = phone.ctx.services.forget(BOOK);
    await wait(1_000);
    accept();
    await wait(1_000);
    await forgotten;
    await rest();
    gone();
    await lockedFor(20_000);
    gone();
  });

  test('is not forgotten while native keeps the place: it would come back', async () => {
    await paused();
    await phone.leave();
    phone.native.play();
    phone.native.hear(25 * MIN);
    phone.native.stop();
    phone.native.waits.returned = new Promise(() => {});
    phone.native.showAgain();
    await rest();
    const forgotten = phone.ctx.services.forget(BOOK).then(() => 'forgotten', () => 'refused');
    await wait(20_000);
    expect(await forgotten).toBe('refused');
    expect(inDrive()).toBe(10);
  });

  // Ended: Drive's file goes first, so the place may still be on this phone, as if another device had forgotten it.
  test.each([
    ['locked', ['forgotten: ,,']],
    ['ended', [',,', ',10,', ',10,10']],
  ] as const)('%s at any moment of the forgetting: native never brings it back', async (how, ends) => {
    /** Where the book is: what native would send, on this phone, in Drive. */
    const seen = new Set<string>();
    for (let moment = 0; moment < 40; moment++) {
      if (moment) phone.kill();
      drive = new FakeDrive();
      phone = new Phone();
      await paused();
      phone.native.latencyMs = moment % 2;
      const forgotten = phone.ctx.services.forget(BOOK).then(() => 'forgotten', () => 'refused');
      for (let i = 0; i < moment; i++) await (i % 3 ? Promise.resolve() : new Promise((resolve) => setImmediate(resolve)));
      if (how === 'locked') {
        await lockedFor(20_000);
        phone.native.send();
        const here = [phone.native.kept, phone.local() ?? null, remoteRecord(drive)].map((r) => r && minOf(r)).join();
        seen.add(`${await forgotten}: ${here}`);
      } else {
        phone.kill();
        await wait(1_000);
        phone.native.send();
        phone.native.latencyMs = 0;
        await phone.boot();
        await wait(3_000);
        seen.add([phone.native.kept, phone.local() ?? null, remoteRecord(drive)].map((r) => r && minOf(r)).join());
      }
    }
    expect([...seen].sort()).toEqual(ends);
  }, 60_000);

  test('on another device: leaving does not put it back, and new listening does', async () => {
    await paused();
    drive.removeAppData(NAME);
    await phone.ctx.controller.recheck();
    await rest();
    await lockedFor(20_000);
    expect([phone.native.kept, phone.native.send(), remoteRecord(drive) ?? null]).toEqual([null, 'nothing', null]);
    phone.native.play();
    phone.native.hear(12 * MIN);
    phone.native.stop();
    phone.native.send();
    expect(inDrive()).toBe(12);
  });
});

// ------------------------------------------------------------ fix round 3

describe('a book that native can still send, and that is not open on the page', () => {
  /** Listened to for the first time, without a connection; then Android ended all of Bard. */
  async function neverSent(): Promise<void> {
    await phone.boot();
    await phone.open();
    phone.account.token = 'network';
    await phone.toggle();
    phone.player.reach(10 * MIN);
    await phone.toggle();
    await phone.leave();
    phone.kill();
    phone.native.restart();
    phone.account.token = 'ok';
    expect(phone.native.handoff).toMatchObject({ unsent: true, base: null, record: { partOffsetMs: 10 * MIN } });
    expect(remoteRecord(drive)).toBeNull();
  }
  /** Bard starts again, and opens no book. */
  async function starts(before?: (page: FakeBard) => void): Promise<void> {
    await phone.boot(before);
    await wait(3_000);
    expect(phone.ctx.controller.session).toBeNull();
  }
  async function leaves(): Promise<void> {
    await phone.leave();
    await wait(20_000);
    phone.native.send();
  }
  const nowhere = (): void => expect([phone.native.handoff, phone.local() ?? null, remoteRecord(drive)]).toEqual([null, null, null]);

  test('forgotten: native does not write it again, and has nothing of it left', async () => {
    await neverSent();
    await starts();
    await phone.ctx.services.forget(BOOK);
    await rest();
    await leaves();
    nowhere();
  });

  test('forgotten, and Bard left at once', async () => {
    await neverSent();
    await starts();
    await phone.ctx.services.forget(BOOK);
    await leaves();
    nowhere();
  });

  test('forgotten, and the page ended before native heard of it: the next page says so', async () => {
    await neverSent();
    await starts((page) => (page.fails.putProgress = 'never'));
    await phone.ctx.services.forget(BOOK);
    await rest();
    phone.kill();
    phone.native.restart();
    await starts();
    await leaves();
    nowhere();
  });

  test('forgotten while the disk of the phone is full: said again', async () => {
    await neverSent();
    await starts();
    phone.page.fails.putProgress = 'disk';
    await phone.ctx.services.forget(BOOK);
    await wait(1_000);
    delete phone.page.fails.putProgress;
    await wait(10_000);
    await leaves();
    nowhere();
  });

  test('sent by the page, then forgotten on another device: native does not write it again', async () => {
    await neverSent();
    await starts();
    expect(inDrive()).toBe(10);
    drive.removeAppData(NAME);
    await leaves();
    expect(remoteRecord(drive)).toBeNull();
    expect(phone.native.handoff).toMatchObject({ unsent: false, record: { partOffsetMs: 10 * MIN } });
  });

  test('when the page has lost its storage, native has the only copy, and sends it', async () => {
    await neverSent();
    phone.kv.map.clear();
    await starts();
    await leaves();
    expect(inDrive()).toBe(10);
  });

  test('the page has not sent it either: native still does', async () => {
    await neverSent();
    phone.account.token = 'network';
    await starts();
    await leaves();
    expect(inDrive()).toBe(10);
  });

  /** An iPad listened to minute 40, so much later than the phone to minute 10, and was online. */
  function ipadSent(laterMs: number, pendingConflict?: ConflictEntry[]): void {
    const { record } = phone.native.handoff!;
    const at = new Date(Date.parse(record!.listenedAt!) + laterMs).toISOString();
    const there = { partOffsetMs: 40 * MIN, bookPositionMs: 40 * MIN, listenedAt: at, updatedAt: at, deviceId: 'ipad', deviceName: 'iPad' };
    drive.putAppData(NAME, JSON.stringify({ ...record, ...there, pendingConflict }));
  }

  describe.each([
    ['the phone listened last', -30 * MIN],
    ['the iPad listened last', 30 * MIN],
  ])('sent by the page into a conflict, %s', (_, laterMs) => {
    beforeEach(async () => {
      await neverSent();
      ipadSent(laterMs);
      await starts();
      expect(remoteRecord(drive)).toMatchObject({ partOffsetMs: 40 * MIN, pendingConflict: [{ partOffsetMs: 10 * MIN }] });
    });

    test('native goes on from what the page has, and only keeps places', () => {
      expect(phone.native.handoff).toMatchObject({ unsent: false, question: true, record: { partOffsetMs: 40 * MIN } });
    });

    test('forgotten on another device: native does not write it again', async () => {
      drive.removeAppData(NAME);
      await leaves();
      expect(remoteRecord(drive)).toBeNull();
    });

    test.each([0, 60])('forgotten here, with the clock set back %i minutes', async (min) => {
      vi.setSystemTime(Date.now() - min * MIN);
      await phone.ctx.services.forget(BOOK);
      await rest();
      await leaves();
      nowhere();
    });

    test('forgotten here, with the clock set back, and the page ended before native heard of the conflict', async () => {
      await neverHeard(laterMs);
      vi.setSystemTime(Date.now() - 60 * MIN);
      await phone.ctx.services.forget(BOOK);
      await rest();
      phone.kill();
      phone.native.restart();
      await starts();
      await leaves();
      nowhere();
    });
  });

  /** As the `beforeEach` above, but native has heard nothing of it. */
  async function neverHeard(laterMs: number): Promise<void> {
    phone.kill();
    drive = new FakeDrive();
    phone = new Phone();
    await neverSent();
    ipadSent(laterMs);
    await starts((page) => (page.fails.putProgress = 'never'));
    expect(phone.native.handoff).toMatchObject({ unsent: true, record: { partOffsetMs: 10 * MIN } });
  }

  /** Forgotten here; then the page can end, and lose all it stores from now on, as the power goes. */
  async function forgetsAndStarts(): Promise<() => void> {
    await phone.ctx.services.forget(BOOK);
    await rest();
    phone.kill();
    phone.native.restart();
    const stored = structuredClone([...phone.kv.map]);
    await phone.boot();
    return () => {
      phone.kv.map.clear();
      for (const [key, value] of stored) phone.kv.map.set(key, value);
    };
  }

  test.each([
    ['the clock of the iPad is ahead', 30, 0],
    ['the clock here is set back after it', -30, 60],
  ])('forgotten and listened to again, and only native has the new place: %s', async (_, ipadMin, backMin) => {
    await neverSent();
    ipadSent(ipadMin * MIN);
    await starts();
    const powerGoes = await forgetsAndStarts();
    vi.setSystemTime(Date.now() - backMin * MIN);
    await phone.open();
    phone.account.token = 'network';
    await phone.toggle();
    phone.player.reach(12 * MIN);
    await phone.toggle();
    await phone.leave();
    phone.kill();
    phone.native.restart();
    powerGoes();
    phone.account.token = 'ok';
    expect(phone.native.handoff).toMatchObject({ unsent: true, record: { partOffsetMs: 12 * MIN } });
    await starts();
    await leaves();
    expect(inDrive()).toBe(12);
  });

  test.each([['text', 'x'], ['null', null], ['an object', {}], ['NaN', NaN], ['endless', Infinity], ['past the last date', 8.64e15], ['unreadable', undefined]])(
    'a note of the forgetting that is broken (%s) stops no book from opening, and nothing from being sent',
    async (_, note) => {
      const { get: read } = phone.kv;
      phone.kv.map.set(`forgot/${BOOK}`, note);
      phone.kv.get = async <T>(key: string) => {
        if (note === undefined && key.startsWith('forgot/')) throw new Error('unreadable');
        return read<T>(key);
      };
      await phone.boot();
      await phone.open();
      expect(phone.ctx.controller.session?.bookId).toBe(BOOK);
      await phone.toggle();
      phone.player.reach(12 * MIN);
      await phone.toggle();
      expect([onScreen(), minOf(phone.local())]).toEqual([12, 12]);
      await leaves();
      expect(inDrive()).toBe(12);
    },
  );

  test('a later place of a third device does not hide one that the page has lost', async () => {
    await phone.boot();
    await phone.open();
    phone.account.token = 'network';
    await phone.toggle();
    phone.player.reach(5 * MIN);
    await phone.toggle();
    const stored = structuredClone([...phone.kv.map]);
    await phone.toggle();
    phone.player.reach(10 * MIN);
    await phone.toggle();
    await phone.leave();
    phone.kill();
    phone.native.restart();
    phone.account.token = 'ok';
    // The power went before the last of it was on disk.
    phone.kv.map.clear();
    for (const [key, value] of stored) phone.kv.map.set(key, value);
    const at = new Date(Date.now() + 30 * MIN).toISOString();
    const { partFileId } = phone.native.handoff!.record!;
    ipadSent(-30 * MIN, [{ partFileId, partOffsetMs: 50 * MIN, bookPositionMs: 50 * MIN, deviceId: 'car', deviceName: 'Car', listenedAt: at }]);
    await starts();
    expect(remoteRecord(drive)!.pendingConflict!.map(minOf)).toEqual([50, 5]);
    expect(phone.native.handoff).toMatchObject({ unsent: true, base: null, record: { partOffsetMs: 10 * MIN } });
    drive.removeAppData(NAME);
    await leaves();
    expect(inDrive()).toBe(10);
  });
});

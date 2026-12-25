/**
 * Plan 1.5 Task 2: the controller answers "which position?" by itself.
 *
 * Several devices run side by side here, each a real controller on a real
 * sync engine, wired as in `compose.ts`, over one in-memory Drive whose
 * replies can be held. `followLatest.test.ts` covers the same through the app.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DriveApiError } from '../../../src/core/drive/driveClient';
import type { IndexEntry } from '../../../src/core/library';
import {
  PlayerController,
  type ControllerState,
  type PendingOpenResult,
  type PositionMove,
} from '../../../src/core/player/controller';
import { DEFAULT_SETTINGS, type Settings } from '../../../src/core/player/rules';
import type { ProgressRecord } from '../../../src/core/sync/records';
import { RemoteMovedError, SyncEngine, type AppDataStore } from '../../../src/core/sync/syncEngine';
import type { Book } from '../../../src/core/types';
import type { KeyValueStore, PlatformPlayer, PlaySource, PlayerActionHandlers, PlayerState } from '../../../src/platform/types';

const MIN = 60_000;
const BOOK = 'book-1';
const OTHER = 'book-2';
const START = Date.parse('2026-12-21T10:00:00.000Z');

class Drive implements AppDataStore {
  readonly files = new Map<string, { text: string; version: string }>();
  readonly puts: string[] = [];
  private version = 0;
  private holds: Array<{ op: 'get' | 'put'; gate: Promise<void>; hit: () => void }> = [];

  /** Holds the next read or write of a progress file until `release()`. A read is answered from now's state. */
  hold(op: 'get' | 'put'): { held: () => boolean; release: () => void } {
    let release!: () => void;
    let held = false;
    const gate = new Promise<void>((r) => (release = r));
    this.holds.push({ op, gate, hit: () => (held = true) });
    return { held: () => held, release };
  }
  private async wait(op: 'get' | 'put', name: string): Promise<void> {
    const i = name.startsWith('progress/') ? this.holds.findIndex((h) => h.op === op) : -1;
    if (i < 0) return;
    const [h] = this.holds.splice(i, 1);
    h!.hit();
    await h!.gate;
  }
  async get(name: string) {
    const file = this.files.get(name);
    const answer = file ? { ...file } : null;
    await this.wait('get', name);
    return answer;
  }
  async put(name: string, text: string) {
    await this.wait('put', name);
    this.puts.push(name);
    const version = `v${++this.version}`;
    this.files.set(name, { text, version });
    return { version };
  }
  async del(name: string) {
    this.files.delete(name);
  }
  async list() {
    return [];
  }
  record(bookId = BOOK): ProgressRecord {
    return JSON.parse(this.files.get(`progress/${bookId}.json`)!.text) as ProgressRecord;
  }
}

class Kv implements KeyValueStore {
  readonly map = new Map<string, unknown>();
  /** How long each read and write takes. */
  takesMs = 0;
  private async wait(): Promise<void> {
    if (this.takesMs) await new Promise((r) => setTimeout(r, this.takesMs));
  }
  async get<T>(key: string) {
    await this.wait();
    return this.map.get(key) as T | undefined;
  }
  async set<T>(key: string, v: T) {
    await this.wait();
    this.map.set(key, v);
  }
  async del(key: string) {
    this.map.delete(key);
  }
  async keys(prefix: string) {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix));
  }
}

/** Reports states at once, like `WebPlayer`; `tick` is a position event. */
class Player {
  readonly calls: string[] = [];
  readonly canSetVolume = true;
  failLoad = false;
  failSeek = false;
  state: PlayerState = 'idle';
  loaded = '';
  /** Over Android's bridge: how long a command is on its way, and its answer again. What it changes is told between the two. */
  answersInMs = 0;
  private stateCb: (s: PlayerState) => void = () => {};
  private positionCb: (part: number, ms: number) => void = () => {};
  handlers: PlayerActionHandlers | null = null;

  async load(sources: PlaySource[], part: number, ms: number) {
    await this.answer();
    if (this.failLoad || !sources[part]) throw new RangeError('no part');
    this.calls.push(`load:${part * 30 * MIN + ms}`);
    this.loaded = `${sources[part]!.fileId}@${ms / MIN}`;
    this.emit('loading');
    this.emit('paused');
    await this.answer();
  }
  private async answer() {
    if (this.answersInMs) await new Promise((r) => setTimeout(r, this.answersInMs));
  }
  async play() {
    if (this.answersInMs) await this.answer();
    this.calls.push('play');
    this.emit('playing');
    await this.answer();
  }
  pause(): void | Promise<void> {
    const done = () => {
      this.calls.push('pause');
      this.emit('paused');
    };
    if (this.answersInMs) return this.answer().then(done).then(() => this.answer());
    done();
  }
  async seek(part: number, ms: number) {
    if (this.answersInMs) await this.answer();
    if (this.failSeek) throw new Error('seek failed');
    this.calls.push(`seek:${part * 30 * MIN + ms}`);
    await this.answer();
  }
  setRate() {}
  setVolume() {}
  setMetadata() {}
  setActionHandlers(h: PlayerActionHandlers) {
    this.handlers = h;
  }
  on(ev: string, cb: (...args: never[]) => void) {
    if (ev === 'state') this.stateCb = cb as never;
    if (ev === 'position') this.positionCb = cb as never;
    return () => {};
  }
  emit(s: PlayerState) {
    if (this.state === s) return;
    this.state = s;
    this.stateCb(s);
  }
  tick(ms: number) {
    this.positionCb(Math.floor(ms / (30 * MIN)), ms % (30 * MIN));
  }
}

const entry = (bookId: string): IndexEntry => ({
  bookId,
  partsKey: 'x',
  meta: { title: bookId },
  parts: [
    { fileId: `${bookId}-p1`, durationMs: 30 * MIN },
    { fileId: `${bookId}-p2`, durationMs: 30 * MIN },
  ],
  chapters: [0, 10, 20, 30, 40, 50].map((m) => ({ title: `At ${m}`, startMs: m * MIN })),
  coverFileId: null as never,
});

function newDevice(drive: Drive, id: string, over: Partial<Settings> = {}, kv = new Kv(), android = false) {
  const settings: Settings = { ...DEFAULT_SETTINGS, ...over };
  const player = new Player();
  if (android) player.answersInMs = 1;
  /** Counts Drive as unreachable for this device only. */
  const net = { offline: false };
  const guard = <A extends unknown[], T>(fn: (...a: A) => Promise<T>) => async (...a: A): Promise<T> => {
    if (net.offline) throw new TypeError('Failed to fetch');
    return fn(...a);
  };
  const remote: AppDataStore = {
    get: guard((n: string) => drive.get(n)),
    put: guard((n: string, t: string) => drive.put(n, t)),
    del: guard((n: string) => drive.del(n)),
    list: () => drive.list(),
  };
  const sync = new SyncEngine(remote, kv, { id, name: id.toUpperCase() });
  const controller = new PlayerController({
    player: player as unknown as PlatformPlayer,
    sync,
    settings: () => settings,
    sourcesFor: (_b, e) => e.parts.map((p) => ({ fileId: p.fileId, url: p.fileId })),
    ...(android ? { ownsPlace: async () => true, mayCommand: async () => true } : {}),
  });
  // As compose.ts wires them.
  sync.onChange(() => void sync.flush());
  sync.onConflict(() => void controller.recheck());
  let state!: ControllerState;
  let decision: PendingOpenResult | null = null;
  let moved: PositionMove | null = null;
  controller.state.subscribe((s) => (state = s));
  controller.decision.subscribe((d) => (decision = d));
  controller.moved.subscribe((m) => (moved = m));
  const d = {
    id,
    kv,
    net,
    settings,
    player,
    sync,
    controller,
    state: () => state,
    decision: () => decision,
    moved: () => moved,
    open: (bookId = BOOK) => controller.open({ id: bookId, title: bookId } as Book, entry(bookId)),
    /** Paused listening up to `ms`, saved and uploaded when reachable. */
    async listen(ms: number) {
      await controller.seekBook(ms);
      await controller.saveNow();
      await settle();
    },
    local: (bookId = BOOK) => kv.map.get(`progress/${bookId}`) as ProgressRecord,
  };
  return d;
}

/** Lets every promise chain that isn't held run to its end. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const at = (min: number) => vi.setSystemTime(START + min * MIN);
const iso = (min: number) => new Date(START + min * MIN).toISOString();

const rejections: unknown[] = [];
const onRejection = (e: unknown) => rejections.push(e);

beforeEach(() => {
  vi.useFakeTimers();
  at(0);
  rejections.length = 0;
  process.on('unhandledRejection', onRejection);
});
afterEach(async () => {
  vi.useRealTimers();
  await new Promise((r) => setTimeout(r, 0));
  process.off('unhandledRejection', onRejection);
  expect(rejections).toEqual([]);
});

/** B listened to 5 min at 10:00; A to 45 min at 11:00. Both uploaded. B has the book closed. */
async function aAhead(over: Partial<Settings> = {}) {
  const drive = new Drive();
  const b0 = newDevice(drive, 'b', over);
  await b0.open();
  await b0.listen(5 * MIN);
  at(60);
  const a = newDevice(drive, 'a', over);
  await a.open();
  a.controller.setSpeed(1.6);
  await a.listen(45 * MIN);
  const b = newDevice(drive, 'b', over, b0.kv);
  at(120);
  return { drive, a, b };
}

/** B plays at `ms` while A's 45 min (listened to at 11:00) has just reached Drive unseen. */
async function bPlaysOverA(ms = 6 * MIN) {
  const { drive, a } = await aAhead();
  const b = newDevice(drive, 'b');
  // B's own older place, so the book opens plainly before A's write shows up.
  const theirs = drive.files.get(`progress/${BOOK}.json`)!;
  drive.files.delete(`progress/${BOOK}.json`);
  await b.open();
  await b.controller.togglePlay();
  drive.files.set(`progress/${BOOK}.json`, theirs);
  b.player.calls.length = 0;
  b.player.tick(ms);
  return { drive, a, b };
}

describe('while another book is being opened', () => {
  // The last look at the old one would put the new one where the old one is.
  it.each([true, false])('a look at the old one changes nothing on the new one (following: %s)', async (followLastPosition) => {
    const d = newDevice(new Drive(), 'a', { followLastPosition });
    await d.open();
    await d.listen(12 * MIN);
    const opening = d.open(OTHER);
    const looking = d.controller.recheck();
    await Promise.all([opening, looking]);
    await settle();
    expect(d.state()).toMatchObject({ bookId: OTHER, bookMs: 0 });
    expect(d.player.calls.filter((c) => c.startsWith('load')).at(-1)).toBe('load:0');
    await d.controller.togglePlay();
    d.player.tick(MIN);
    await d.controller.togglePlay();
    await settle();
    expect([d.local(OTHER).bookPositionMs, d.local().bookPositionMs]).toEqual([MIN, 12 * MIN]);
  });

  it('a question about the old one is not asked of the new one', async () => {
    const { b } = await aAhead({ followLastPosition: false });
    await b.open(OTHER);
    await b.open();
    const question = b.decision()!;
    const opening = b.open(OTHER);
    const asked = b.controller.requestDecision(question);
    await Promise.all([opening, asked]);
    await settle();
    expect(b.state()).toMatchObject({ bookId: OTHER, bookMs: 0, awaitingDecision: false });
    expect(b.decision()).toBeNull();
  });

  type D = ReturnType<typeof newDevice>;
  /** What is done with the old book: how it stood, and where it may stand afterwards, in minutes. */
  const taps: Record<string, { how: 'playing' | 'paused' | 'asked'; wait?: number; tap: (d: D) => unknown; ends: number[] }> = {
    'nothing more, playing': { how: 'playing', tap: () => {}, ends: [46] },
    'nothing more, paused': { how: 'paused', tap: () => {}, ends: [46] },
    'Undo, playing': { how: 'playing', tap: (d) => d.controller.undoMove(), ends: [5, 46] },
    'Undo, paused': { how: 'paused', tap: (d) => d.controller.undoMove(), ends: [5, 46] },
    'an answer: here': { how: 'asked', tap: (d) => answer(d, 'local'), ends: [5, 45] },
    'an answer: there': { how: 'asked', tap: (d) => answer(d, 'remote'), ends: [5, 45] },
    'a look': { how: 'playing', tap: (d) => d.controller.recheck(), ends: [46] },
    'a question': { how: 'paused', tap: (d) => d.controller.requestDecision(asked(d)), ends: [46] },
    'a seek': { how: 'playing', tap: (d) => d.controller.seekBook(20 * MIN), ends: [46, 20] },
    'a skip': { how: 'paused', tap: (d) => d.controller.skip(-MIN), ends: [46, 45] },
    'a bookmark': { how: 'paused', tap: (d) => d.controller.seekPlace({ bookPositionMs: 0, partFileId: 'gone', partOffsetMs: 20 * MIN }), ends: [46, 0, 50] },
    'Play': { how: 'paused', tap: (d) => d.controller.togglePlay(), ends: [46] },
    'Play on the lock screen': { how: 'paused', tap: (d) => d.player.handlers!.play(), ends: [46] },
    'a time on the lock screen': { how: 'paused', tap: (d) => d.player.handlers!.seekTo(MIN, 0), ends: [46, 1] },
    'Play after a while': { how: 'paused', wait: 30 * MIN, tap: (d) => d.controller.togglePlay(), ends: [46, 46 - 2 / 60] },
    'Pause': { how: 'playing', tap: (d) => d.controller.togglePlay(), ends: [46] },
    'finished': { how: 'paused', tap: (d) => d.controller.markFinished(true), ends: [46] },
  };
  const answer = (d: D, which: 'local' | 'remote'): Promise<void> | undefined => {
    const q = d.decision();
    if (q?.kind !== 'other-device') return undefined;
    return d.controller.choose({ ...q[which]!, record: q[which]! }, d.controller.decisionToken()!);
  };
  const asked = (d: D): PendingOpenResult => {
    const local = d.local();
    return { kind: 'other-device', local, remote: { ...local, deviceId: 'c', deviceName: 'C', partFileId: 'book-1-p1', partOffsetMs: 3 * MIN, bookPositionMs: 3 * MIN, listenedAt: iso(130) } } as PendingOpenResult;
  };

  /** The old book as `how` says, 46 minutes in (asked: here at 5, elsewhere at 45); the other one was left at minute 12. */
  async function twoBooks(how: 'playing' | 'paused' | 'asked', android: boolean, takesMs: number) {
    const { drive, b: before } = await aAhead({ followLastPosition: how !== 'asked' });
    const b = newDevice(drive, 'b', { followLastPosition: how !== 'asked' }, before.kv, android);
    const finished: string[] = [];
    Object.assign(b.controller, { onFinished: (id: string) => finished.push(id) });
    const passes = async <T>(p: Promise<T>): Promise<T> => (await vi.advanceTimersByTimeAsync(1_000), p);
    await passes(b.open(OTHER));
    b.player.tick(12 * MIN);
    await passes(b.controller.saveNow());
    await passes(b.open());
    if (how !== 'asked') {
      await passes(b.controller.togglePlay());
      b.player.tick(46 * MIN);
      if (how === 'paused') await passes(b.controller.togglePlay());
      expect(b.moved()).toMatchObject({ previous: { bookPositionMs: 5 * MIN } });
    } else expect(b.decision()).not.toBeNull();
    b.kv.takesMs = takesMs;
    b.player.calls.length = 0;
    return { ...b, finished };
  }

  // One moment after the other, as far as the opening goes. Each tap was, for some of them, one on the new book.
  describe.each([
    ['web', false, 0], ['web, slow storage', false, 1], ['Android', true, 0], ['Android, slow storage', true, 1],
  ] as const)('%s', (_, android, takesMs) => {
    it.each(Object.entries(taps))('the tapped book wins, and nothing is lost: %s', async (name, { how, wait = 0, tap, ends }) => {
      const wrong: string[] = [];
      for (let moment = -30; moment < 70; moment++) {
        const d = await twoBooks(how, android, takesMs);
        vi.setSystemTime(Date.now() + wait);
        const go = () => void Promise.resolve(tap(d)).catch(() => {});
        // Before 0 it is tapped first, and the other book that much later.
        if (moment < 0) go();
        // Moments between timers count as well as those between the steps of a promise.
        const pass = async (n: number, steps: boolean) => {
          for (let i = 0; i < n; i++) await (steps ? Promise.resolve() : vi.advanceTimersByTimeAsync(i % 3 ? 0 : 1));
        };
        if (moment < 0) await pass(-moment % 15, moment < -15);
        d.player.calls.length = 0;
        const shown = new Set<number>();
        d.controller.state.subscribe((s) => s.bookId === OTHER && shown.add(s.bookMs / MIN));
        const opening = d.open(OTHER);
        if (moment >= 0) await pass(moment % 35, moment < 35);
        // Once the other book is there, its own bar is on screen.
        const tooLate = d.state().bookId !== BOOK;
        if (!tooLate && moment >= 0) go();
        await vi.advanceTimersByTimeAsync(3_000);
        await opening;
        const old = d.local().bookPositionMs / MIN;
        const seen = {
          book: d.state().bookId, at: d.state().bookMs / MIN, playing: d.state().playing, plays: d.player.state,
          loaded: d.player.loaded, decision: d.decision(), bar: d.moved(), other: d.local(OTHER).bookPositionMs / MIN,
          mark: d.local(OTHER).finished, finished: d.finished.includes(OTHER), choosing: d.controller.isChoosing(BOOK), goTo: d.controller.session!.goTo,
        };
        const right = {
          book: OTHER, at: 12, playing: false, plays: 'paused', loaded: `${OTHER}-p1@12`, decision: null, bar: null, other: 12,
          mark: false, finished: false, choosing: false, goTo: null,
        };
        if (JSON.stringify(seen) !== JSON.stringify(right) || !(tooLate ? [ends.at(-1), 46, 5] : ends).includes(old)) {
          wrong.push(`${moment}: ${JSON.stringify({ ...seen, old })}`);
        }
        // What was heard of the old one is there, and an Undo that was tapped is kept.
        if (!tooLate && name.startsWith('Undo') && old !== 5) wrong.push(`${moment}: the Undo is lost`);
        if ([...shown].some((min) => min !== 0 && min !== 12)) wrong.push(`${moment}: shows ${[...shown].join()}`);
        // A Play that was on its way when the other book was tapped is stopped by it; none comes later.
        const { calls } = d.player;
        if (calls.lastIndexOf('play') > calls.indexOf('pause')) wrong.push(`${moment}: ${calls.join()}`);
      }
      expect(wrong).toEqual([]);
    }, 60_000);
  });

  it.each([false, true])('Undo while the same book is opened again goes back all the same (Android: %s)', async (android) => {
    for (let moment = 0; moment < 35; moment++) {
      const d = await twoBooks('playing', android, moment % 2);
      void d.open();
      for (let i = 0; i < moment; i++) await (i % 3 ? Promise.resolve() : vi.advanceTimersByTimeAsync(1));
      if (!d.moved()) break; // it is open
      void d.controller.undoMove();
      await vi.advanceTimersByTimeAsync(3_000);
      expect([moment, d.state().bookMs / MIN, d.player.loaded, d.local().bookPositionMs / MIN]).toEqual([moment, 5, 'book-1-p1@5', 5]);
    }
  });

  /** The same book tapped again, `moment` steps after the answer to its question, or before it when that is below 0. */
  describe.each([
    ['web', false, 0], ['web, slow storage', false, 1], ['Android', true, 0], ['Android, slow storage', true, 1],
  ] as const)('an answer while the same book is opened again: %s', (_, android, takesMs) => {
    it.each([['here', 'local', 5], ['there', 'remote', 45]] as const)('%s', async (_name, which, min) => {
      const wrong: string[] = [];
      let answered = 0;
      for (let moment = -60; moment < 60; moment++) {
        const d = await twoBooks('asked', android, takesMs);
        const steps = async (n: number) => {
          for (let i = 0; i < n; i++) await (i % 3 ? Promise.resolve() : vi.advanceTimersByTimeAsync(1));
        };
        const asks: number[] = [];
        let choice: Promise<void> | undefined;
        if (moment < 0) {
          void d.open();
          await steps(-moment);
          choice = answer(d, which);
        } else {
          choice = answer(d, which);
          await steps(moment);
          void d.open();
        }
        if (!choice) continue; // the question is not up just then
        answered++;
        choice.catch(() => {});
        d.controller.state.subscribe(() => d.decision() && asks.push(1));
        asks.length = 0;
        await vi.advanceTimersByTimeAsync(5_000);
        const seen = [d.decision(), asks.length, d.state().bookMs / MIN, d.player.loaded, d.controller.isChoosing(BOOK)];
        const right = [null, 0, min, min === 45 ? 'book-1-p2@15' : 'book-1-p1@5', false];
        if (JSON.stringify(seen) !== JSON.stringify(right)) wrong.push(`${moment}: ${JSON.stringify(seen).slice(0, 200)}`);
      }
      expect(answered).toBeGreaterThan(60);
      expect(wrong).toEqual([]);
    }, 60_000);
  });

  it('a question that comes while its answer is applied, also to a book opened again, is not asked', async () => {
    for (const again of [false, true]) {
      for (let moment = 0; moment < 20; moment++) {
        const d = await twoBooks('asked', true, 1);
        const question = d.decision()!;
        const choice = answer(d, 'local')!;
        choice.catch(() => {});
        if (again) void d.open();
        for (let i = 0; i < moment; i++) await (i % 3 ? Promise.resolve() : vi.advanceTimersByTimeAsync(1));
        if (!d.controller.isChoosing(BOOK)) break; // the answer is done
        const asked = vi.fn();
        d.controller.state.subscribe(() => d.decision() && asked());
        void d.controller.requestDecision(question);
        await vi.advanceTimersByTimeAsync(5_000);
        expect([again, moment, asked.mock.calls.length, d.decision(), d.state().bookMs / MIN]).toEqual([again, moment, 0, null, 5]);
      }
    }
  });

  it.each(['a look', 'a question'])('%s that came too early counts after an opening that failed', async (what) => {
    const d = newDevice(new Drive(), 'a');
    await d.open();
    await d.listen(12 * MIN);
    await d.controller.seekBook(13 * MIN);
    const get = vi.spyOn(d.sync, 'open');
    vi.spyOn(d.sync, 'save').mockRejectedValueOnce(new Error('full'));
    const opening = d.open(OTHER);
    await (what === 'a look' ? d.controller.recheck() : d.controller.requestDecision(asked(d as D)));
    await expect(opening).rejects.toMatchObject({ name: 'PlaceNotSavedError', cause: { message: 'full' } });
    await settle();
    expect(get.mock.calls.map(([id]) => id)).toEqual([BOOK]);
    get.mockClear();
    await Promise.all([d.open(OTHER), d.controller.recheck()]); // and not after one that went well
    expect(get.mock.calls.map(([id]) => id)).toEqual([OTHER]);
    await d.open();
    expect(d.state()).toMatchObject({ bookId: BOOK, bookMs: 13 * MIN, awaitingDecision: false });
  });
});

it('a bookmark in a file that is gone: nothing says that it went there when the seek failed', async () => {
  const d = newDevice(new Drive(), 'a');
  await d.open();
  const gone = { bookPositionMs: 0, partFileId: 'gone', partOffsetMs: 20 * MIN };
  d.player.failSeek = true;
  await d.controller.seekPlace(gone);
  expect([d.state().bookMs, d.moved()]).toEqual([0, null]);
  d.player.failSeek = false;
  await d.controller.seekPlace(gone);
  expect(d.moved()).toMatchObject({ missing: 'unknown', toMs: d.state().bookMs });
});

/** Plan 3.1: only the player of the Android app can say that it went wrong. */
it('after a seek that failed, a sleep timer still ends with the chapter that is heard', async () => {
  const d = newDevice(new Drive(), 'a');
  await d.open();
  await d.controller.togglePlay();
  d.player.tick(5 * MIN);
  d.controller.setSleepTimer({ kind: 'endOfChapter' });
  d.player.failSeek = true;
  await d.controller.seekBook(35 * MIN);
  expect([d.state().bookMs, d.state().playing]).toEqual([5 * MIN, true]);
  d.player.tick(10 * MIN);
  expect([d.state().playing, d.state().sleep]).toEqual([false, null]);
});


describe('another book is opened', () => {
  type D = ReturnType<typeof newDevice>;
  const question = (d: D): PendingOpenResult => {
    const local = d.local();
    const place = { partFileId: 'book-1-p1', partOffsetMs: 3 * MIN, bookPositionMs: 3 * MIN, listenedAt: iso(130) };
    return { kind: 'other-device', local, remote: { ...local, deviceId: 'c', deviceName: 'C', ...place } } as PendingOpenResult;
  };
  /** What else is done with the old book, and where it may stand afterwards, in minutes. */
  const taps: Record<string, { tap: (d: D) => unknown; ends: number[] }> = {
    nothing: { tap: () => {}, ends: [46] },
    Undo: { tap: (d) => d.controller.undoMove(), ends: [5] },
    'a look': { tap: (d) => d.controller.recheck(), ends: [46] },
    'a question': { tap: (d) => d.controller.requestDecision(question(d)), ends: [46] },
    'a seek': { tap: (d) => d.controller.seekBook(20 * MIN), ends: [46, 20] },
    'Play or Pause': { tap: (d) => d.controller.togglePlay(), ends: [46] },
    finished: { tap: (d) => d.controller.markFinished(true), ends: [46] },
  };

  /** The old book moved from 5 to 45 minutes and was heard up to 46; the other one was left at 12. `moved`: then sought to 47, not saved yet. */
  async function twoBooks(how: 'playing' | 'paused' | 'moved', takesMs: number) {
    at(0);
    const { b } = await aAhead();
    await b.open(OTHER);
    await b.listen(12 * MIN);
    await b.open();
    await b.controller.togglePlay();
    b.player.tick(46 * MIN);
    if (how !== 'playing') await b.controller.togglePlay();
    await settle();
    if (how === 'moved') await b.controller.seekBook(47 * MIN);
    expect(b.moved()).toMatchObject({ previous: { bookPositionMs: 5 * MIN } });
    b.kv.takesMs = takesMs;
    const finished: string[] = [];
    Object.assign(b.controller, { onFinished: (id: string) => finished.push(id) });
    return { ...b, finished };
  }

  // The old one's save, or what is still tapped on it, ends while the new one opens. It must not count for that.
  describe.each(['playing', 'paused', 'moved'] as const)('while one is %s', (how) => {
    it.each(Object.entries(taps))('both keep their places; also tapped: %s', async (_name, { tap, ends }) => {
      const wrong: string[] = [];
      let moments = 0;
      for (const takesMs of [0, 1]) {
        for (let moment = 0; moment < 40; moment++) {
          const d = await twoBooks(how, takesMs);
          d.player.calls.length = 0;
          const opening = d.open(OTHER);
          for (let i = 0; i < moment; i++) await (takesMs && i % 3 === 0 ? vi.advanceTimersByTimeAsync(1) : Promise.resolve());
          if (d.state().bookId !== BOOK) break; // from here on a tap is on the new one
          moments++;
          void Promise.resolve(tap(d)).catch(() => {});
          await vi.advanceTimersByTimeAsync(2_000);
          await opening;
          const seen = [d.state().bookId, d.state().bookMs / MIN, d.local(OTHER).bookPositionMs / MIN, d.state().playing, d.player.calls.includes('play'), d.finished.includes(OTHER), d.decision(), d.moved()];
          const old = d.local().bookPositionMs / MIN;
          if (JSON.stringify(seen) !== JSON.stringify([OTHER, 12, 12, false, false, false, null, null]) || !(ends.includes(old) || (how === 'moved' && ends.includes(46) && old === 47))) {
            wrong.push(`storage ${takesMs} ms, moment ${moment}: ${JSON.stringify(seen)}, the old one at ${old}`);
          }
        }
      }
      expect(wrong).toEqual([]);
      expect(moments).toBeGreaterThan(how === 'moved' ? 10 : 1);
    }, 30_000);
  });

  it('when that fails, the old one can be played on', async () => {
    const d = newDevice(new Drive(), 'a');
    await d.open();
    d.controller.setSpeed(1.5); // not saved yet
    vi.spyOn(d.sync, 'save').mockRejectedValueOnce(new Error('full'));
    await expect(d.open(OTHER)).rejects.toMatchObject({ name: 'PlaceNotSavedError', cause: { message: 'full' } });
    await d.controller.togglePlay();
    expect(d.state()).toMatchObject({ bookId: BOOK, playing: true });
  });
});

describe('not playing', () => {
  it("follows another device's newer listening, with its speed, and says so", async () => {
    const { b } = await aAhead();
    const result = await b.open();
    expect(result).toMatchObject({ kind: 'ok', record: { bookPositionMs: 45 * MIN } });
    expect(b.decision()).toBeNull();
    expect(b.state()).toMatchObject({ bookMs: 45 * MIN, speed: 1.6, awaitingDecision: false, chapterIndex: 4 });
    expect(b.moved()).toMatchObject({ bookId: BOOK, toMs: 45 * MIN, deviceName: 'A', previous: { bookPositionMs: 5 * MIN } });
  });

  it('following writes nothing, now or when the page hides', async () => {
    const { drive, b } = await aAhead();
    drive.puts.length = 0;
    await b.open();
    await b.controller.saveIfChanged();
    await settle();
    expect(drive.puts).toEqual([]);
    expect(drive.record().deviceId).toBe('a');
  });

  it("this device's newer offline listening wins and reaches Drive, without a bar", async () => {
    const { drive, b } = await aAhead();
    b.net.offline = true;
    await b.sync.save({ bookId: BOOK, partFileId: 'book-1-p1', partOffsetMs: 20 * MIN, bookPositionMs: 20 * MIN, speed: 1.2, finished: false });
    await settle();
    b.net.offline = false;
    at(180);
    await b.open();
    expect(b.state()).toMatchObject({ bookMs: 20 * MIN, speed: 1.2 });
    expect(b.moved()).toBeNull();
    expect(drive.record()).toMatchObject({ bookPositionMs: 20 * MIN, listenedAt: iso(120), speed: 1.2 });
    const puts = drive.puts.length;
    await b.controller.saveIfChanged();
    await settle();
    expect(drive.puts).toHaveLength(puts);
  });

  it('the pause before a followed position counts from when it was listened to', async () => {
    const { a, b } = await aAhead();
    // A conflict answered now is stamped now; the listening is an hour old.
    a.controller.setSpeed(1);
    await a.controller.saveNow();
    await settle();
    await b.open();
    await b.controller.togglePlay();
    expect(b.player.calls).toContain(`seek:${45 * MIN - 10_000}`);
  });

  it('no bar for a move of exactly 30 s; one for 30 001 ms', async () => {
    for (const [delta, bar] of [[30_000, false], [30_001, true]] as const) {
      const drive = new Drive();
      const b = newDevice(drive, 'b');
      await b.open();
      await b.listen(5 * MIN);
      at(10);
      const theirs = { ...drive.record(), bookPositionMs: 5 * MIN + delta, partOffsetMs: 5 * MIN + delta, deviceId: 'a', deviceName: 'A', updatedAt: iso(10), listenedAt: iso(10) };
      await drive.put(`progress/${BOOK}.json`, JSON.stringify(theirs));
      await b.controller.recheck();
      expect(b.state().bookMs).toBe(5 * MIN + delta);
      expect(b.moved() !== null).toBe(bar);
      at(0);
    }
  });

  it('play is refused until the answer is recorded; a headphone button cannot start it either', async () => {
    const { drive, b } = await aAhead();
    const opened = drive.hold('get');
    const answered = drive.hold('get');
    const opening = b.open();
    await settle();
    expect(opened.held()).toBe(true);
    await b.controller.togglePlay();
    opened.release();
    await settle();
    expect(answered.held()).toBe(true);
    expect(b.state().awaitingDecision).toBe(true);
    await b.controller.togglePlay();
    expect(b.player.calls).not.toContain('play');
    b.player.emit('playing'); // the element started by itself
    expect(b.player.state).toBe('paused');
    expect(b.state().playing).toBe(false);
    answered.release();
    await opening;
    expect(b.state()).toMatchObject({ awaitingDecision: false, bookMs: 45 * MIN });
    await b.controller.togglePlay();
    expect(b.player.calls).toContain('play');
  });

  it('a book opened meanwhile is not moved, and A reopened during the answer still lands right', async () => {
    const { drive, b } = await aAhead();
    drive.hold('get').release(); // open()'s read passes
    const answer = drive.hold('get');
    const first = b.open();
    await settle();
    expect(answer.held()).toBe(true);
    await b.open(OTHER);
    const again = b.open();
    await settle();
    answer.release();
    expect((await first).kind).toBe('superseded');
    expect((await again).kind).toBe('ok');
    expect(b.state()).toMatchObject({ bookId: BOOK, bookMs: 45 * MIN, awaitingDecision: false });

    const other = newDevice(drive, 'b', {}, b.kv);
    await drive.put(`progress/${BOOK}.json`, JSON.stringify({ ...drive.record(), bookPositionMs: 15 * MIN, partFileId: 'book-1-p1', partOffsetMs: 15 * MIN, listenedAt: iso(119), updatedAt: iso(119) }));
    drive.hold('get').release();
    const late = drive.hold('get');
    const stale = other.open();
    await settle();
    await other.open(OTHER);
    late.release();
    expect((await stale).kind).toBe('superseded');
    expect(other.state()).toMatchObject({ bookId: OTHER, bookMs: 0 });
    expect(other.moved()).toBeNull();
  });

  it('a place sought while paused, not yet saved, is weighed as this device\'s newest', async () => {
    const { drive, a, b } = await aAhead();
    await b.open();
    b.controller.dismissMove();
    at(130);
    await a.listen(50 * MIN);
    at(140);
    await b.controller.seekBook(47 * MIN); // within the chapter: not saved by itself
    const puts = drive.puts.length;
    const result = await b.sync.open(BOOK);
    expect(result.kind).toBe('other-device');
    await b.controller.requestDecision(result as PendingOpenResult);
    await settle();
    expect(b.state()).toMatchObject({ bookMs: 47 * MIN, awaitingDecision: false });
    expect(b.player.calls.filter((c) => c.startsWith('load'))).toEqual([`load:${45 * MIN}`]); // already there
    expect(b.moved()).toBeNull();
    expect(drive.puts.length).toBeGreaterThan(puts);
    expect(drive.record().bookPositionMs).toBe(47 * MIN);
  });

  it('a jump within the paused book while a re-check waits for Drive is not taken back', async () => {
    const { drive, b } = await aAhead();
    await b.open();
    const read = drive.hold('get');
    const checking = b.controller.recheck();
    await settle();
    await b.controller.seekBook(47 * MIN);
    read.release();
    await checking;
    await settle();
    expect(b.state()).toMatchObject({ bookMs: 47 * MIN, awaitingDecision: false });
    expect(drive.record().bookPositionMs).toBe(47 * MIN);
  });

  it('marking finished while the answer is on its way is not lost', async () => {
    const { drive, b } = await aAhead();
    drive.hold('get').release();
    const answer = drive.hold('get');
    const opening = b.open();
    await settle();
    expect(answer.held()).toBe(true);
    const marking = b.controller.markFinished(true);
    answer.release();
    await opening;
    await marking;
    await settle();
    expect(drive.record()).toMatchObject({ finished: true, bookPositionMs: 45 * MIN });
  });
});

describe('Drive moved during the answer (R1)', () => {
  it('weighs the fresh result: newer listening is followed, not overwritten', async () => {
    for (const bIsNewest of [false, true]) {
      const { drive, a, b } = await aAhead();
      if (bIsNewest) {
        b.net.offline = true;
        await b.sync.save({ bookId: BOOK, partFileId: 'book-1-p1', partOffsetMs: 20 * MIN, bookPositionMs: 20 * MIN, speed: 1, finished: false });
        await settle();
        b.net.offline = false;
      }
      const answering = vi.spyOn(b.sync, bIsNewest ? 'resolve' : 'adopt');
      const read = drive.hold('get');
      const opening = b.open();
      await settle();
      expect(read.held()).toBe(true);
      at(121);
      await a.listen(50 * MIN);
      read.release(); // answered from before A's write
      await opening;
      expect(answering).toHaveBeenCalled(); // the answer B would have given first
      expect(b.state()).toMatchObject({ bookMs: 50 * MIN, awaitingDecision: false });
      expect(b.moved()).toMatchObject({ toMs: 50 * MIN, previous: { bookPositionMs: (bIsNewest ? 20 : 5) * MIN } });
      expect(drive.record()).toMatchObject({ deviceId: 'a', bookPositionMs: 50 * MIN });
      at(0);
    }
  });

  it('a RemoteMovedError is retried twice, then the prompt shows the freshest positions', async () => {
    const { drive, b } = await aAhead();
    let n = 0;
    vi.spyOn(b.sync, 'adopt').mockImplementation(async () => {
      n += 1;
      const pos = (45 + n) * MIN;
      await drive.put(`progress/${BOOK}.json`, JSON.stringify({ ...drive.record(), bookPositionMs: pos, partOffsetMs: pos - 30 * MIN }));
      throw new RemoteMovedError();
    });
    const result = await b.open();
    expect(n).toBe(3);
    expect(result).toMatchObject({ kind: 'other-device', remote: { bookPositionMs: 47 * MIN } });
    expect(b.decision()).toEqual(result);
    expect(b.state().awaitingDecision).toBe(true);
    expect(b.moved()).toBeNull();
  });

  it('two devices answering the same conflict agree, with one write between them', async () => {
    const drive = new Drive();
    const at9 = { bookPositionMs: 9 * MIN, partFileId: 'book-1-p1', partOffsetMs: 9 * MIN, deviceId: 'c', deviceName: 'C', listenedAt: iso(-60) };
    await drive.put(`progress/${BOOK}.json`, JSON.stringify({ schemaVersion: 1, bookId: BOOK, speed: 1, finished: false, updatedAt: iso(-30), ...at9, bookPositionMs: 40 * MIN, partFileId: 'book-1-p2', partOffsetMs: 10 * MIN, deviceId: 'd', deviceName: 'D', listenedAt: iso(-30), pendingConflict: [at9] }));
    drive.puts.length = 0;
    const a = newDevice(drive, 'a');
    const b = newDevice(drive, 'b');
    // A is writing its answer when B, still seeing the conflict, starts on its own.
    const put = drive.hold('put');
    const opening = a.open();
    await settle();
    expect(put.held()).toBe(true);
    drive.hold('get').release();
    const both = b.open();
    put.release();
    await Promise.all([opening, both]);
    await settle();
    expect(drive.puts.length).toBeLessThanOrEqual(2);
    expect(a.state().bookMs).toBe(40 * MIN);
    expect(b.state().bookMs).toBe(40 * MIN);
    const writes = drive.puts.length;
    for (const d of [a, b]) {
      await d.controller.recheck();
      await d.controller.saveIfChanged();
      await settle();
      expect(d.decision()).toBeNull();
    }
    expect(drive.puts).toHaveLength(writes);
    expect(drive.record().pendingConflict).toBeUndefined();
  });

  it('a fresh result without a question loads that record, and the bar names the move', async () => {
    const { drive, b } = await aAhead();
    vi.spyOn(b.sync, 'adopt').mockImplementationOnce(async () => {
      throw new RemoteMovedError();
    });
    // The second look finds nothing left to ask: Drive's record is simply the newest.
    const realOpen = b.sync.open.bind(b.sync);
    let opens = 0;
    vi.spyOn(b.sync, 'open').mockImplementation(async (id) => {
      opens += 1;
      if (opens === 1) return realOpen(id);
      return { kind: 'ok', record: drive.record() };
    });
    const result = await b.open();
    expect(result.kind).toBe('ok');
    expect(b.state()).toMatchObject({ bookMs: 45 * MIN, awaitingDecision: false });
    expect(b.moved()).toMatchObject({ toMs: 45 * MIN, deviceName: 'A', previous: { bookPositionMs: 5 * MIN } });
  });
});

describe('an answer cut off (R12)', () => {
  /** B heard 20 min offline at 12:00; A, at 45 min since 11:00, changed only its speed at 12:30. */
  async function bUnsynced() {
    const { drive, a, b } = await aAhead();
    b.net.offline = true;
    await b.sync.save({ bookId: BOOK, partFileId: 'book-1-p1', partOffsetMs: 20 * MIN, bookPositionMs: 20 * MIN, speed: 1, finished: false });
    await settle();
    at(150);
    a.controller.setSpeed(2);
    await a.controller.saveNow();
    await settle();
    expect(drive.record()).toMatchObject({ bookPositionMs: 45 * MIN, updatedAt: iso(150), listenedAt: iso(60) });
    at(160);
    b.net.offline = false;
    return { drive, a, b };
  }

  /** Opens the book and cuts it off before Drive's reply is used, by another book or by closing the app. */
  async function cutOff(drive: Drive, b: ReturnType<typeof newDevice>, how: 'other book' | 'relaunch') {
    const read = drive.hold('get');
    const opening = b.open();
    await settle();
    expect(read.held()).toBe(true);
    if (how === 'other book') {
      await b.open(OTHER);
      read.release();
      expect((await opening).kind).toBe('superseded');
      return b;
    }
    vi.spyOn(b.sync, 'resolve').mockReturnValue(new Promise(() => {}));
    vi.spyOn(b.sync, 'adopt').mockReturnValue(new Promise(() => {}));
    read.release();
    await settle();
    return newDevice(drive, 'b', b.settings, b.kv);
  }

  for (const how of ['other book', 'relaunch'] as const) {
    for (const first of ['save', 'flush'] as const) {
      it(`${how}, ${first} first: reopens at the newest listening, and it stays in Drive`, async () => {
        const { drive, b: before } = await bUnsynced();
        const b = await cutOff(drive, before, how);
        if (first === 'flush') await b.sync.flush();
        await b.open();
        expect(b.state()).toMatchObject({ bookMs: 20 * MIN, awaitingDecision: false });
        expect(b.moved()).toBeNull();
        await b.controller.togglePlay();
        at(161);
        b.player.tick(21 * MIN);
        await b.controller.saveNow();
        await b.sync.flush();
        await settle();
        expect(b.state()).toMatchObject({ bookMs: 21 * MIN, playing: true });
        expect(drive.record()).toMatchObject({ bookPositionMs: 21 * MIN, deviceId: 'b' });
        expect(drive.record().pendingConflict).toBeUndefined();
      });
    }

    it(`${how}, listening kept only locally while a conflict was pending, which A then settled`, async () => {
      const { drive, a, b: b0 } = await bUnsynced();
      await b0.sync.flush(); // records the conflict
      expect(drive.record().pendingConflict).toHaveLength(1);
      await b0.sync.save({ bookId: BOOK, partFileId: 'book-1-p1', partOffsetMs: 25 * MIN, bookPositionMs: 25 * MIN, speed: 1, finished: false });
      expect(b0.kv.map.has(`syncq/progress/${BOOK}.json`)).toBe(false);
      at(170);
      await a.sync.open(BOOK);
      await a.sync.resolve(BOOK, { bookPositionMs: 45 * MIN, partFileId: 'book-1-p2', partOffsetMs: 15 * MIN }, { listenedAt: iso(60) });
      const b = await cutOff(drive, b0, how);
      await b.open();
      await settle();
      expect(b.state()).toMatchObject({ bookMs: 25 * MIN, awaitingDecision: false });
      expect(drive.record()).toMatchObject({ bookPositionMs: 25 * MIN, deviceId: 'b' });
    });
  }

  it('followed after being cut off, the bar still says so', async () => {
    const { drive, b } = await aAhead();
    await cutOff(drive, b, 'other book');
    await b.open();
    expect(b.moved()).toMatchObject({ toMs: 45 * MIN, previous: { bookPositionMs: 5 * MIN } });
  });

  for (const how of ['the app closed before the next save', 'the load rejecting'] as const) {
    it(`setting off, "Stay here" with ${how}: this place is kept`, async () => {
      const { drive, a, b } = await aAhead({ followLastPosition: false });
      // A conflict is pending; B listens on to 20 min, only here; A settles it at 45 min, written later.
      b.net.offline = true;
      await b.sync.save({ bookId: BOOK, partFileId: 'book-1-p1', partOffsetMs: 10 * MIN, bookPositionMs: 10 * MIN, speed: 1, finished: false });
      b.net.offline = false;
      await b.sync.flush();
      expect(drive.record().pendingConflict).toHaveLength(1);
      at(130);
      await b.sync.save({ bookId: BOOK, partFileId: 'book-1-p1', partOffsetMs: 20 * MIN, bookPositionMs: 20 * MIN, speed: 1, finished: false });
      at(170);
      await a.sync.open(BOOK);
      await a.sync.resolve(BOOK, { bookPositionMs: 45 * MIN, partFileId: 'book-1-p2', partOffsetMs: 15 * MIN });
      at(180);
      const asked = await b.open();
      if (asked.kind !== 'other-device') throw new Error(`expected other-device, got ${asked.kind}`);
      b.net.offline = true; // nothing but this device can remember the answer
      if (how === 'the load rejecting') {
        b.player.failLoad = true;
        await b.controller.choose(asked.local!).catch(() => {});
      } else {
        vi.spyOn(b.player, 'load').mockReturnValue(new Promise(() => {}));
        void b.controller.choose(asked.local!);
      }
      await settle();
      expect(b.local()).toMatchObject({ bookPositionMs: 20 * MIN, deviceId: 'b', listenedAt: iso(180) });

      const again = newDevice(drive, 'b', { followLastPosition: false }, b.kv);
      expect(await again.open()).toMatchObject({ kind: 'ok', record: { bookPositionMs: 20 * MIN } });
      expect(again.state()).toMatchObject({ bookMs: 20 * MIN, awaitingDecision: false });
      await again.sync.flush();
      expect(drive.record()).toMatchObject({ bookPositionMs: 20 * MIN, deviceId: 'b' });
      expect(drive.record().pendingConflict).toBeUndefined();
    });
  }

  it('setting off, "Resume there" writes nothing before the next save', async () => {
    const { drive, b } = await aAhead({ followLastPosition: false });
    const asked = await b.open();
    if (asked.kind !== 'other-device') throw new Error(`expected other-device, got ${asked.kind}`);
    const puts = drive.puts.length;
    const kept = structuredClone(b.local());
    await b.controller.choose(asked.remote);
    await settle();
    expect(b.state().bookMs).toBe(45 * MIN);
    expect(b.local()).toEqual(kept);
    expect(b.kv.map.has(`syncq/progress/${BOOK}.json`)).toBe(false);
    expect(drive.puts).toHaveLength(puts);
  });

  it('setting off: asked again until answered, then not any more', async () => {
    for (const stay of [true, false]) {
      const { drive, b: before } = await aAhead({ followLastPosition: false });
      expect((await before.open()).kind).toBe('other-device');
      const b = newDevice(drive, 'b', { followLastPosition: false }, before.kv);
      const asked = await b.open();
      if (asked.kind !== 'other-device') throw new Error(`expected other-device, got ${asked.kind}`);
      await b.controller.choose(stay ? asked.local! : asked.remote);
      const place = (stay ? 5 : 45) * MIN;
      await b.controller.togglePlay();
      b.player.tick(place + 2 * MIN);
      b.player.pause();
      await settle();
      expect(b.decision()).toBeNull();
      expect(drive.record()).toMatchObject({ bookPositionMs: place + 2 * MIN });
      expect(drive.record().pendingConflict).toBeUndefined();
      expect((await b.open()).kind).toBe('ok');
      at(0);
    }
  });
});

describe("a re-check takes over what another device set (R13)", () => {
  /** B is at 5 min in Drive, then `sec` further offline; A marks the book finished at 2x. */
  async function markedElsewhere(sec: number, playing = false) {
    const drive = new Drive();
    const b = newDevice(drive, 'b');
    await b.open();
    await b.listen(5 * MIN);
    if (playing) await b.controller.togglePlay();
    b.net.offline = true;
    at(1);
    const a = newDevice(drive, 'a');
    await a.open();
    a.controller.setSpeed(2);
    await a.controller.markFinished(true);
    await settle();
    at(2);
    if (playing) b.player.tick(5 * MIN + sec * 1000);
    else if (sec) await b.controller.seekBook(5 * MIN + sec * 1000);
    b.net.offline = false;
    return { drive, b };
  }

  for (const playing of [false, true]) {
    for (const flushFirst of [false, true]) {
      it(`${playing ? 'playing' : 'paused'}, newer listening here${flushFirst ? ', after a flush' : ''}: finished stays set`, async () => {
        const { drive, b } = await markedElsewhere(20, playing);
        if (flushFirst) await b.controller.saveNow().then(settle);
        await b.controller.recheck();
        await settle();
        await b.controller.saveNow();
        await settle();
        expect(b.state()).toMatchObject({ bookMs: 5 * MIN + 20_000, playing });
        expect(drive.record()).toMatchObject({ bookPositionMs: 5 * MIN + 20_000, finished: true });
      });
    }
  }

  it('Drive read before the local save is newer: finished stays set', async () => {
    const { drive, b } = await markedElsewhere(20);
    b.net.offline = true;
    await b.controller.saveNow();
    b.net.offline = false;
    // The reply is A's record; B's listening is the later one.
    vi.spyOn(b.sync, 'open').mockResolvedValueOnce({ kind: 'ok', record: { ...drive.record(), updatedAt: iso(3) } });
    await b.controller.recheck();
    await settle();
    expect(b.local()).toMatchObject({ bookPositionMs: 5 * MIN + 20_000, finished: true });
  });

  it('at the same place it takes finished and speed, and writes nothing', async () => {
    const { drive, b } = await markedElsewhere(0);
    const puts = drive.puts.length;
    await b.controller.recheck();
    await b.controller.saveIfChanged();
    await settle();
    expect(b.state().speed).toBe(2);
    expect(drive.puts).toHaveLength(puts);
    at(3);
    await b.listen(6 * MIN);
    expect(drive.record()).toMatchObject({ bookPositionMs: 6 * MIN, finished: true, speed: 2 });
  });

  it('a mark removed here meanwhile stays removed', async () => {
    const { drive, b } = await markedElsewhere(0);
    await b.controller.recheck();
    b.net.offline = true;
    await b.controller.markFinished(false);
    const old = drive.record();
    vi.spyOn(b.sync, 'open').mockResolvedValueOnce({ kind: 'ok', record: old });
    await b.controller.recheck();
    b.net.offline = false;
    await b.controller.saveNow();
    await settle();
    expect(drive.record().finished).toBe(false);
  });

  it('a plain re-check whose load fails keeps this place, speed and flag', async () => {
    const { drive, b } = await markedElsewhere(0);
    // A second window of this device went further.
    await drive.put(`progress/${BOOK}.json`, JSON.stringify({ ...drive.record(), deviceId: 'b', bookPositionMs: 9 * MIN, partOffsetMs: 9 * MIN, listenedAt: iso(3), updatedAt: iso(3) }));
    b.player.failLoad = true;
    const puts = drive.puts.length;
    await b.controller.recheck();
    expect(b.state()).toMatchObject({ bookMs: 5 * MIN, speed: 1, awaitingDecision: false });
    await b.controller.saveIfChanged();
    await settle();
    expect(drive.puts).toHaveLength(puts);
    expect(drive.record().bookPositionMs).toBe(9 * MIN);
  });
});

describe('failures with the gate closed end in the prompt', () => {
  it('recording the answer fails', async () => {
    const { b } = await aAhead();
    vi.spyOn(b.sync, 'adopt').mockRejectedValue(new Error('disk full'));
    const result = await b.open();
    expect(result.kind).toBe('other-device');
    expect(b.decision()?.kind).toBe('other-device');
    if (result.kind === 'other-device') await b.controller.choose(result.remote);
    expect(b.state()).toMatchObject({ bookMs: 45 * MIN, awaitingDecision: false });
  });

  it('loading the followed position fails, from open and from a re-check', async () => {
    const { a, b } = await aAhead();
    b.player.failLoad = true;
    expect((await b.open()).kind).toBe('other-device');
    expect(b.decision()).not.toBeNull();
    b.player.failLoad = false;
    await b.open();
    expect(b.decision()).toBeNull();
    at(125);
    await a.listen(50 * MIN);
    b.player.failLoad = true;
    await b.controller.recheck();
    expect(b.decision()?.kind).toBe('other-device');
    expect(b.state().awaitingDecision).toBe(true);
    b.player.failLoad = false;
    const d = b.decision()!;
    if (d.kind === 'other-device') await b.controller.choose(d.remote);
    expect(b.state()).toMatchObject({ bookMs: 50 * MIN, awaitingDecision: false });
  });

  it('a plain load failure still rejects open(), as before', async () => {
    const b = newDevice(new Drive(), 'b');
    b.player.failLoad = true;
    await expect(b.open()).rejects.toThrow(RangeError);
  });

  it('a requestDecision nobody awaits never rejects', async () => {
    const { b } = await aAhead();
    await b.open(OTHER);
    vi.spyOn(b.sync, 'open').mockRejectedValue(new Error('no store'));
    await b.controller.recheck();
    expect(b.state().awaitingDecision).toBe(false);
  });
});

describe('playing here', () => {
  it('neither pauses nor jumps; Drive ends up at this position', async () => {
    const { drive, b } = await bPlaysOverA();
    await b.controller.saveNow();
    await settle();
    expect(b.player.calls).toEqual([]);
    expect(b.state()).toMatchObject({ playing: true, bookMs: 6 * MIN, awaitingDecision: false });
    expect(b.decision()).toBeNull();
    expect(b.moved()).toBeNull();
    expect(drive.record()).toMatchObject({ deviceId: 'b', bookPositionMs: 6 * MIN });
    expect(drive.record().pendingConflict).toBeUndefined();
    // Later saves sync again.
    b.player.tick(7 * MIN);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(drive.record().bookPositionMs).toBe(7 * MIN);
  });

  /** The playing answer's Drive read (or write) is held, with B at 6 min. */
  async function held(op: 'get' | 'put') {
    const { drive, a, b } = await bPlaysOverA();
    await vi.advanceTimersByTimeAsync(10_000); // the next 20 s save falls inside the 15 s a read may take
    const realResolve = b.sync.resolve.bind(b.sync);
    let hold!: ReturnType<Drive['hold']>;
    vi.spyOn(b.sync, 'resolve').mockImplementationOnce((...args) => {
      hold = drive.hold(op);
      return realResolve(...args);
    });
    await b.controller.saveNow();
    await settle();
    expect(hold.held()).toBe(true);
    at(121);
    return { drive, a, b, hold };
  }

  for (const op of ['get', 'put'] as const) {
    it(`slow Drive (${op}): what was heard meanwhile is saved locally at once, and in Drive after`, async () => {
      const { drive, b, hold } = await held(op);
      b.player.tick(8 * MIN);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(b.local().bookPositionMs).toBe(8 * MIN);
      b.player.tick(9 * MIN);
      hold.release();
      await settle();
      expect(b.player.calls).toEqual([]);
      expect(b.local().bookPositionMs).toBe(9 * MIN);
      expect(drive.record().bookPositionMs).toBe(9 * MIN);
    });

    it(`slow Drive (${op}): paused meanwhile, the pause position ends up saved`, async () => {
      const { drive, b, hold } = await held(op);
      b.player.tick(8 * MIN);
      b.player.pause();
      await settle();
      hold.release();
      await settle();
      expect(b.state()).toMatchObject({ bookMs: 8 * MIN, playing: false, awaitingDecision: false });
      expect(b.local()).toMatchObject({ bookPositionMs: 8 * MIN });
      expect(drive.record()).toMatchObject({ bookPositionMs: 8 * MIN, deviceId: 'b' });
      expect(drive.record().pendingConflict).toBeUndefined();
    });

    it(`slow Drive (${op}): another book opened meanwhile, the first keeps its last position`, async () => {
      const { drive, b, hold } = await held(op);
      b.player.tick(8 * MIN);
      // The other book's own read must not wait behind the hold.
      const opening = b.open(OTHER);
      await settle();
      hold.release();
      await opening;
      await settle();
      expect(b.state()).toMatchObject({ bookId: OTHER, bookMs: 0 });
      expect(b.local().bookPositionMs).toBe(8 * MIN);
      expect(drive.record().bookPositionMs).toBe(8 * MIN);
      expect(drive.files.has(`progress/${OTHER}.json`)).toBe(false);
      // And reopening finds it.
      await b.open();
      expect(b.state().bookMs).toBe(8 * MIN);
      expect(b.moved()).toBeNull();
    });
  }

  it('the first book reopened while its answer is still on its way resumes where it was', async () => {
    const { b, hold } = await held('get');
    b.player.tick(8 * MIN);
    await b.open(OTHER);
    const again = b.open();
    await settle();
    expect(b.state().awaitingDecision).toBe(true);
    hold.release();
    await again;
    expect(b.state()).toMatchObject({ bookId: BOOK, bookMs: 8 * MIN, awaitingDecision: false });
  });

  it('a failure neither pauses nor prompts; the next pause settles it (R4)', async () => {
    const { drive, b } = await bPlaysOverA();
    const fail = vi.spyOn(b.sync, 'resolve').mockRejectedValue(new Error('disk full'));
    await b.controller.saveNow();
    await settle();
    expect(b.player.calls).toEqual([]);
    expect(b.decision()).toBeNull();
    expect(b.state()).toMatchObject({ playing: true, awaitingDecision: false });
    expect(drive.record().pendingConflict).toHaveLength(1); // still recorded
    fail.mockRestore();
    at(121);
    b.player.tick(8 * MIN);
    b.player.pause();
    await settle();
    expect(b.state()).toMatchObject({ bookMs: 8 * MIN, awaitingDecision: false });
    expect(drive.record()).toMatchObject({ bookPositionMs: 8 * MIN, deviceId: 'b' });
    expect(drive.record().pendingConflict).toBeUndefined();
  });

  it('paused while the failing answer was on its way: asked again with the pause position', async () => {
    const { drive, b } = await bPlaysOverA();
    let fail!: (e: Error) => void;
    vi.spyOn(b.sync, 'resolve').mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    await b.controller.saveNow();
    await settle();
    at(121);
    b.player.tick(8 * MIN);
    b.player.pause();
    await settle();
    fail(new Error('disk full'));
    await settle();
    expect(b.decision()).toBeNull();
    expect(b.state()).toMatchObject({ bookMs: 8 * MIN, awaitingDecision: false });
    expect(drive.record()).toMatchObject({ bookPositionMs: 8 * MIN, deviceId: 'b' });
  });

  it('paused while the flush is still recording the conflict: the pause position wins', async () => {
    const { drive, b } = await bPlaysOverA();
    const put = drive.hold('put');
    await b.controller.saveNow();
    await settle();
    expect(put.held()).toBe(true);
    at(121);
    b.player.tick(8 * MIN);
    b.player.pause();
    await settle();
    put.release();
    await settle();
    expect(b.state()).toMatchObject({ bookMs: 8 * MIN, awaitingDecision: false });
    expect(b.local().bookPositionMs).toBe(8 * MIN);
    expect(drive.record()).toMatchObject({ bookPositionMs: 8 * MIN, deviceId: 'b' });
    expect(drive.record().pendingConflict).toBeUndefined();
  });

  it('when even that fails, the prompt offers the pause position', async () => {
    const { b } = await bPlaysOverA();
    vi.spyOn(b.sync, 'resolve').mockRejectedValue(new Error('disk full'));
    await b.controller.saveNow();
    await settle();
    at(121);
    b.player.tick(8 * MIN);
    b.player.pause();
    await settle();
    const d = b.decision();
    expect(d?.kind).toBe('conflict');
    if (d?.kind === 'conflict') expect(d.entries[0]).toMatchObject({ bookPositionMs: 8 * MIN, deviceId: 'b' });
    expect(b.state().awaitingDecision).toBe(true);
  });

  it('a failure is also settled by the next open', async () => {
    const { drive, b } = await bPlaysOverA();
    vi.spyOn(b.sync, 'resolve').mockRejectedValue(new Error('disk full'));
    await b.controller.saveNow();
    await settle();
    b.player.tick(8 * MIN);
    await vi.advanceTimersByTimeAsync(20_000);
    const relaunched = newDevice(drive, 'b', {}, b.kv);
    await relaunched.open();
    expect(relaunched.state().bookMs).toBe(8 * MIN);
    expect(drive.record().bookPositionMs).toBe(8 * MIN);
  });

  it("keeps Drive's finished flag and the live speed", async () => {
    const { drive, a, b } = await bPlaysOverA();
    await a.controller.markFinished(true);
    await settle();
    b.controller.setSpeed(2);
    await b.controller.saveNow();
    await settle();
    expect(drive.record()).toMatchObject({ bookPositionMs: 6 * MIN, speed: 2, finished: true });
  });
});

describe('questions during an answer (R5)', () => {
  it('waits its turn, then is answered from a fresh look', async () => {
    const { drive, a, b } = await aAhead();
    drive.hold('get').release();
    const answer = drive.hold('get');
    const opening = b.open();
    await settle();
    expect(answer.held()).toBe(true);
    let running = 0;
    let most = 0;
    for (const name of ['adopt', 'resolve', 'open'] as const) {
      const real = (b.sync[name] as (...args: unknown[]) => Promise<unknown>).bind(b.sync);
      (vi.spyOn(b.sync, name) as unknown as { mockImplementation(f: (...a: unknown[]) => Promise<unknown>): void }).mockImplementation(async (...args) => {
        most = Math.max(most, ++running);
        try {
          return await real(...args);
        } finally {
          running -= 1;
        }
      });
    }
    at(121);
    await a.listen(50 * MIN);
    const opens = vi.mocked(b.sync.open).mock.calls.length;
    const q1 = b.controller.recheck();
    const q2 = b.controller.recheck();
    await settle();
    expect(vi.mocked(b.sync.open).mock.calls.length).toBe(opens); // nothing in parallel
    answer.release();
    await Promise.all([opening, q1, q2]);
    expect(vi.mocked(b.sync.open).mock.calls.length).toBe(opens + 1); // one look for both
    expect(most).toBe(1);
    expect(b.state().bookMs).toBe(50 * MIN);
    expect(b.moved()).toMatchObject({ toMs: 50 * MIN });
  });

  it('a re-check that finds nothing new leaves the player alone', async () => {
    const { b } = await aAhead();
    await b.open();
    b.player.calls.length = 0;
    await b.controller.recheck();
    expect(b.player.calls).toEqual([]);
    expect(b.moved()).not.toBeNull();
  });

  it('playback started from outside while a re-check waits for Drive is not interrupted', async () => {
    const { drive, a, b } = await aAhead();
    await b.open();
    at(125);
    await a.listen(50 * MIN);
    const read = drive.hold('get');
    const checking = b.controller.recheck();
    await settle();
    expect(read.held()).toBe(true);
    await b.player.play(); // headphones: Bard's own Play waits for the look (R24)
    b.player.calls.length = 0;
    b.player.tick(46 * MIN);
    read.release();
    await checking;
    await settle();
    expect(b.player.calls).toEqual([]);
    expect(b.state()).toMatchObject({ playing: true, bookMs: 46 * MIN });
    expect(drive.record()).toMatchObject({ deviceId: 'b', bookPositionMs: 46 * MIN });
  });
});

describe('the setting off', () => {
  it('asks, on open and for a question while playing', async () => {
    const { a, b } = await aAhead({ followLastPosition: false });
    expect((await b.open()).kind).toBe('other-device');
    expect(b.decision()?.kind).toBe('other-device');
    expect(b.moved()).toBeNull();
    const d = b.decision()!;
    if (d.kind === 'other-device') await b.controller.choose(d.remote);
    await b.controller.togglePlay();
    at(125);
    await a.listen(10 * MIN);
    const result = await b.sync.open(BOOK);
    b.player.calls.length = 0;
    void b.controller.requestDecision(result as PendingOpenResult);
    expect(b.player.calls).toEqual(['pause']);
    expect(b.state().awaitingDecision).toBe(true);
  });

  it('a prompt already showing stays when the setting is turned on', async () => {
    const { b } = await aAhead({ followLastPosition: false });
    await b.open();
    b.settings.followLastPosition = true;
    await b.controller.recheck();
    expect(b.decision()?.kind).toBe('other-device');
    expect(b.state().awaitingDecision).toBe(true);
  });
});

describe('Undo', () => {
  async function followed() {
    const w = await aAhead();
    await w.b.open();
    expect(w.b.moved()).not.toBeNull();
    at(121);
    return w;
  }

  it('goes back, tells Drive, and leaves nothing for the page hide to write', async () => {
    const { drive, a, b } = await followed();
    await b.controller.undoMove();
    await settle();
    expect(b.moved()).toBeNull();
    expect(b.state()).toMatchObject({ bookMs: 5 * MIN, playing: false, awaitingDecision: false });
    expect(drive.record()).toMatchObject({ bookPositionMs: 5 * MIN, listenedAt: iso(121), deviceId: 'b' });
    const puts = drive.puts.length;
    await b.controller.saveIfChanged();
    await settle();
    expect(drive.puts).toHaveLength(puts);
    await a.controller.recheck();
    expect(a.state().bookMs).toBe(5 * MIN);
  });

  it('while playing: never saves the wrong place, and plays on from the old one', async () => {
    const { drive, b } = await followed();
    await b.controller.togglePlay();
    b.player.tick(45 * MIN + 2_000);
    const read = drive.hold('get');
    const put = drive.hold('put');
    drive.puts.length = 0;
    const undoing = b.controller.undoMove();
    b.player.tick(45 * MIN + 3_000); // a last tick
    await vi.advanceTimersByTimeAsync(10_000);
    expect(b.state()).toMatchObject({ playing: false, awaitingDecision: true });
    expect(b.local().bookPositionMs).toBe(5 * MIN);
    read.release();
    await undoing; // stored; the upload may take for ever
    expect(b.state()).toMatchObject({ playing: true, bookMs: 5 * MIN });
    expect(b.player.calls.slice(-2)).toEqual([`load:${5 * MIN}`, 'play']);
    put.release();
    await settle();
    expect(drive.record().bookPositionMs).toBe(5 * MIN);
  });

  it('a second click does nothing', async () => {
    const { b } = await followed();
    const resolve = vi.spyOn(b.sync, 'resolve');
    await Promise.all([b.controller.undoMove(), b.controller.undoMove()]);
    await b.controller.undoMove();
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('works offline; the other device follows once it is uploaded', async () => {
    const { a, b } = await followed();
    b.net.offline = true;
    await b.controller.undoMove();
    expect(b.state()).toMatchObject({ bookMs: 5 * MIN, awaitingDecision: false });
    b.net.offline = false;
    await b.sync.flush();
    await a.controller.recheck();
    expect(a.state().bookMs).toBe(5 * MIN);
  });

  it('a book opened meanwhile is not moved, and the choice is still recorded', async () => {
    const { drive, b } = await followed();
    const put = drive.hold('put');
    const undoing = b.controller.undoMove();
    await settle();
    await b.open(OTHER);
    put.release();
    await undoing;
    await settle();
    expect(b.state()).toMatchObject({ bookId: OTHER, bookMs: 0, awaitingDecision: false });
    expect(b.player.calls).not.toContain('play');
    expect(drive.record().bookPositionMs).toBe(5 * MIN);
  });

  for (const what of ['recording', 'loading'] as const) {
    it(`${what} fails: the player stays where it is, usable, and Undo can be tried again`, async () => {
      const { b } = await followed();
      await b.controller.togglePlay();
      b.player.tick(46 * MIN);
      if (what === 'recording') vi.spyOn(b.sync, 'resolve').mockRejectedValueOnce(new Error('disk full'));
      else b.player.failLoad = true;
      await b.controller.undoMove();
      expect(b.state()).toMatchObject({ bookMs: 46 * MIN, awaitingDecision: false, playing: true, speed: 1.6, chapterIndex: 4 });
      expect(b.moved()).not.toBeNull();
      b.player.failLoad = false;
      await b.controller.undoMove();
      expect(b.state().bookMs).toBe(5 * MIN);
    });
  }

  it('an answer that finishes first does not leave the gate open under Undo', async () => {
    const { drive, a, b } = await followed();
    at(122);
    await a.listen(50 * MIN);
    const adopting = drive.hold('get'); // the re-check's look
    const checking = b.controller.recheck();
    await settle();
    expect(adopting.held()).toBe(true);
    // Stored at the tap already (plan 3.1), so its read of Drive is the next one.
    const reading = drive.hold('get');
    const undoing = b.controller.undoMove();
    adopting.release();
    await checking;
    await settle();
    expect(reading.held()).toBe(true);
    expect(b.state().awaitingDecision).toBe(true);
    await b.controller.saveIfChanged();
    reading.release();
    await undoing;
    await settle();
    expect(b.state()).toMatchObject({ bookMs: 5 * MIN, awaitingDecision: false });
    expect(b.moved()).toBeNull();
    expect(drive.record().bookPositionMs).toBe(5 * MIN);
  });

  it('during a playing answer, the user\'s Undo has the last word', async () => {
    const { drive, a, b } = await followed();
    await b.controller.togglePlay();
    at(122);
    await a.listen(50 * MIN);
    b.player.tick(46 * MIN);
    const realResolve = b.sync.resolve.bind(b.sync);
    let hold!: ReturnType<Drive['hold']>;
    vi.spyOn(b.sync, 'resolve').mockImplementationOnce((...args) => {
      hold = drive.hold('get');
      return realResolve(...args);
    });
    await b.controller.saveNow();
    await settle();
    expect(hold.held()).toBe(true);
    const undoing = b.controller.undoMove();
    hold.release();
    await undoing;
    await settle();
    expect(b.state()).toMatchObject({ bookMs: 5 * MIN, playing: true });
    expect(drive.record().bookPositionMs).toBe(5 * MIN);
  });
});

describe('the bar', () => {
  it('goes after 15 s of playing, not of waiting', async () => {
    const { b } = await aAhead();
    await b.open();
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(b.moved()).not.toBeNull();
    await b.controller.togglePlay();
    await vi.advanceTimersByTimeAsync(10_000);
    await b.controller.togglePlay();
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(b.moved()).not.toBeNull();
    await b.controller.togglePlay();
    await vi.advanceTimersByTimeAsync(4_900);
    expect(b.moved()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    expect(b.moved()).toBeNull();
    await b.controller.togglePlay();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('closes on request or when another book opens, and leaves no timer', async () => {
    const { b } = await aAhead();
    await b.open();
    await b.open(); // the same book again keeps it
    expect(b.moved()).not.toBeNull();
    await b.controller.togglePlay();
    await b.open(OTHER);
    expect(b.moved()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    const { b: c } = await aAhead();
    await c.open();
    await c.controller.togglePlay();
    c.controller.dismissMove();
    expect(c.moved()).toBeNull();
    c.player.pause();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('only listening makes a place newer (final review, C1)', () => {
  const FILE = `progress/${BOOK}.json`;

  /** B's place is 6 min, listened to at 12:00, unsent; A's 45 min of 12:30 is in Drive. */
  async function bBehind(over: Partial<Settings> = {}) {
    const drive = new Drive();
    const b = newDevice(drive, 'b', over);
    await b.open();
    await b.listen(5 * MIN);
    at(120);
    b.net.offline = true;
    await b.listen(6 * MIN);
    at(150);
    const a = newDevice(drive, 'a', { followLastPosition: true });
    await a.open();
    await a.listen(45 * MIN);
    at(180);
    b.net.offline = false;
    return { drive, a, b };
  }

  it.each([
    ['speed', (d: ReturnType<typeof newDevice>) => d.controller.setSpeed(1.5)],
    ['a finished mark', (d: ReturnType<typeof newDevice>) => void d.controller.markFinished(true)],
  ])('%s changed while the flush records the conflict: the newer listening is followed', async (_what, change) => {
    const { drive, a, b } = await bBehind();
    const look = drive.hold('get'); // the flush's own read
    const flushing = b.sync.flush();
    await settle();
    expect(look.held()).toBe(true);
    const next = drive.hold('get'); // the look the conflict asks for
    look.release();
    await flushing;
    await settle();
    expect(next.held()).toBe(true);
    expect(drive.record().pendingConflict).toHaveLength(1);
    change(b); // the local copy's head is A's place by now
    await settle();
    next.release();
    await settle();
    expect(b.state().bookMs).toBe(45 * MIN);
    expect(b.moved()).toMatchObject({ toMs: 45 * MIN, previous: { bookPositionMs: 6 * MIN } });
    expect(drive.record()).toMatchObject({ bookPositionMs: 45 * MIN, listenedAt: iso(150) });
    expect(drive.record().pendingConflict).toBeUndefined();
    await a.controller.recheck();
    expect(a.state().bookMs).toBe(45 * MIN);
  });

  it('a speed not saved yet when the conflict comes in does not count as listening', async () => {
    const { drive, b } = await bBehind();
    b.controller.setSpeed(1.5);
    await b.sync.flush();
    await settle();
    expect(b.state().bookMs).toBe(45 * MIN);
    expect(b.moved()).not.toBeNull();
    expect(drive.record()).toMatchObject({ bookPositionMs: 45 * MIN, listenedAt: iso(150) });
  });

  it.each(['speed', 'place'] as const)('%s changed during a look that finds a newer place without a question', async (what) => {
    const drive = new Drive();
    const b = newDevice(drive, 'b');
    await b.open();
    await b.listen(5 * MIN);
    at(10);
    // A second window of this device: no other device, so no question.
    await drive.put(FILE, JSON.stringify({ ...drive.record(), bookPositionMs: 25 * MIN, partOffsetMs: 25 * MIN, listenedAt: iso(10), updatedAt: iso(10) }));
    at(20);
    const look = drive.hold('get');
    const looking = b.controller.recheck();
    await settle();
    if (what === 'speed') b.controller.setSpeed(1.5);
    else await b.controller.seekBook(8 * MIN);
    look.release();
    await looking;
    await settle();
    const expected = what === 'speed' ? { bookPositionMs: 25 * MIN, listenedAt: iso(10) } : { bookPositionMs: 8 * MIN, listenedAt: iso(20) };
    expect(b.state().bookMs).toBe(expected.bookPositionMs);
    expect(drive.record()).toMatchObject(expected);
  });

  it('a speed saved at a place this device has moved on from in another window does not go back there', async () => {
    const drive = new Drive();
    const one = newDevice(drive, 'b');
    await one.open();
    await one.listen(5 * MIN);
    at(10);
    const two = newDevice(drive, 'b', {}, one.kv);
    await two.open();
    await two.listen(25 * MIN);
    at(20);
    one.controller.setSpeed(1.5);
    await one.controller.saveIfChanged();
    await settle();
    expect(drive.record()).toMatchObject({ bookPositionMs: 25 * MIN, listenedAt: iso(10) });
    await one.controller.markFinished(true);
    await settle();
    expect(drive.record()).toMatchObject({ bookPositionMs: 25 * MIN, listenedAt: iso(10), finished: true });
    // Real listening there still counts.
    await one.listen(6 * MIN);
    expect(drive.record()).toMatchObject({ bookPositionMs: 6 * MIN, listenedAt: iso(20) });
  });

  it('a book opened at the start and never listened to does not beat listening elsewhere', async () => {
    const drive = new Drive();
    const b = newDevice(drive, 'b');
    await b.open();
    b.net.offline = true;
    b.controller.setSpeed(1.2);
    await b.controller.saveNow();
    await settle();
    at(60);
    const a = newDevice(drive, 'a');
    await a.open();
    await a.listen(45 * MIN);
    at(120);
    b.net.offline = false;
    b.controller.setSpeed(1.5);
    await b.sync.flush();
    await settle();
    expect(b.state().bookMs).toBe(45 * MIN);
    expect(drive.record()).toMatchObject({ bookPositionMs: 45 * MIN, listenedAt: iso(60) });
  });

  it.each([true, false])('after a merge at the same place, a speed change keeps the later listening (setting %s)', async (followLastPosition) => {
    const drive = new Drive();
    const b = newDevice(drive, 'b', { followLastPosition });
    await b.open();
    await b.listen(5 * MIN);
    b.net.offline = true;
    at(10);
    await b.listen(5 * MIN + 5_000);
    at(20);
    const a = newDevice(drive, 'a', { followLastPosition });
    await a.open();
    await a.listen(5 * MIN + 20_000);
    at(30);
    b.net.offline = false;
    await b.sync.flush();
    await settle();
    expect(drive.record()).toMatchObject({ bookPositionMs: 5 * MIN + 20_000, listenedAt: iso(20) });
    at(40);
    b.controller.setSpeed(1.5);
    await b.controller.saveNow();
    await settle();
    expect(drive.record()).toMatchObject({ speed: 1.5, listenedAt: iso(20) });
  });

  describe('with the setting off', () => {
    const OFF = { followLastPosition: false };

    it('the prompt shows when each place was really listened to', async () => {
      const { drive, b } = await bBehind(OFF);
      const look = drive.hold('get');
      const flushing = b.sync.flush();
      await settle();
      const next = drive.hold('get');
      look.release();
      await flushing;
      await settle();
      b.controller.setSpeed(1.5);
      await b.controller.saveIfChanged();
      next.release();
      await settle();
      // The wiring here re-checks through the controller, which asks.
      const d = b.decision();
      if (d?.kind !== 'conflict') throw new Error('expected a conflict prompt');
      expect(d.entries.map((e) => [e.bookPositionMs, e.listenedAt])).toEqual([
        [45 * MIN, iso(150)],
        [6 * MIN, iso(120)],
      ]);
      expect(d.ownLatest).toBeUndefined();
    });

    it('"Resume there" keeps the time of that listening; a speed change there does not renew it', async () => {
      const { drive, b } = await aAhead(OFF);
      await b.open();
      const q = b.decision();
      if (q?.kind !== 'other-device') throw new Error('expected a question');
      await b.controller.choose(q.remote, b.controller.decisionToken()!);
      at(130);
      b.controller.setSpeed(1.5);
      await b.controller.saveIfChanged();
      await settle();
      expect(drive.record()).toMatchObject({ bookPositionMs: 45 * MIN, speed: 1.5, listenedAt: iso(60) });
    });

    it('"Resume there" to an older place is a choice made now, and stays chosen', async () => {
      const { drive, b } = await aAhead(OFF);
      b.net.offline = true;
      await b.open();
      await b.listen(8 * MIN); // at 12:00, later than A's
      b.net.offline = false;
      at(125);
      const again = newDevice(drive, 'b', OFF, b.kv);
      await again.open();
      const q = again.decision();
      if (q?.kind !== 'other-device') throw new Error('expected a question');
      await again.controller.choose(q.remote, again.controller.decisionToken()!);
      at(130);
      again.controller.setSpeed(1.5);
      await again.controller.saveIfChanged();
      await settle();
      expect(drive.record()).toMatchObject({ bookPositionMs: 45 * MIN, speed: 1.5, listenedAt: iso(125) });
    });

    it('a plain open: a mark or speed keeps the time, also when another place reached the local copy', async () => {
      const { drive, b } = await bBehind(OFF);
      const again = newDevice(drive, 'b', OFF, b.kv);
      b.net.offline = true;
      again.net.offline = true;
      await again.open();
      again.net.offline = false;
      const hold = drive.hold('get');
      const flushing = again.sync.flush();
      await settle();
      const next = drive.hold('get');
      hold.release();
      await flushing;
      await settle();
      await again.controller.markFinished(true);
      next.release();
      await settle();
      expect(again.local()).toMatchObject({ bookPositionMs: 6 * MIN, listenedAt: iso(120), finished: true });
    });
  });
});

describe('Play after a look at Drive that failed (R21)', () => {
  /**
   * A's 45 min is in Drive; this device could not read it. New to the book, it
   * opened at the start; otherwise at its own 5 min.
   */
  async function unread(over: Partial<Settings> = {}, isNew = true) {
    const w = await aAhead(over);
    const { drive, a } = w;
    const b = isNew ? newDevice(drive, 'c', over) : w.b;
    b.net.offline = true;
    expect((await b.open()).kind).toBe(isNew ? 'none' : 'ok');
    b.net.offline = false;
    b.player.calls.length = 0;
    return { drive, a, b };
  }

  it('looks once more, follows, then plays', async () => {
    const { drive, b } = await unread();
    await b.controller.togglePlay();
    await settle();
    expect(b.player.calls).toContain('play');
    expect(b.player.calls.indexOf(`load:${45 * MIN}`)).toBeLessThan(b.player.calls.indexOf('play'));
    expect(b.state().playing).toBe(true);
    expect(b.state().bookMs).toBeGreaterThan(44 * MIN);
    expect(drive.record().bookPositionMs).toBe(45 * MIN);
    // Drive answered: the next Play does not ask again.
    await b.controller.togglePlay();
    const opens = vi.spyOn(b.sync, 'open');
    await b.controller.togglePlay();
    expect(opens).not.toHaveBeenCalled();
  });

  it('Drive hanging: plays after 2 s, and a late reply does not move it', async () => {
    const { drive, b } = await unread();
    const read = drive.hold('get');
    const playing = b.controller.togglePlay();
    void b.controller.togglePlay(); // an impatient second tap changes nothing
    await vi.advanceTimersByTimeAsync(1_900);
    expect(read.held()).toBe(true);
    expect(b.player.calls).toEqual([]);
    expect(b.state().awaitingDecision).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    await playing;
    expect(b.player.calls).toEqual(['play']);
    b.player.tick(3_000);
    read.release();
    await settle();
    expect(b.player.calls).toEqual(['play']);
    expect(b.state()).toMatchObject({ playing: true, bookMs: 3_000 });
    b.player.pause();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['the browser says so', 'the read fails'])('offline (%s): plays without delay', async (how) => {
    const { b } = await unread();
    const opens = vi.spyOn(b.sync, 'open');
    if (how === 'the read fails') b.net.offline = true;
    else vi.stubGlobal('navigator', { onLine: false });
    try {
      await b.controller.togglePlay(); // no timer runs here
    } finally {
      vi.unstubAllGlobals();
    }
    expect(b.player.calls).toEqual(['play']);
    expect(opens).toHaveBeenCalledTimes(how === 'the read fails' ? 1 : 0);
    b.player.pause();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('works from the lock screen, whose pause button calls it off', async () => {
    const { drive, b } = await unread();
    const read = drive.hold('get');
    b.player.handlers!.play();
    await settle();
    b.player.handlers!.pause();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(b.player.calls).not.toContain('play');
    read.release();
    await settle();
    expect(b.state()).toMatchObject({ playing: false, bookMs: 45 * MIN });

    const again = await unread();
    again.b.player.handlers!.play();
    await settle();
    expect(again.b.state().playing).toBe(true);
    expect(again.b.player.calls).toContain(`load:${45 * MIN}`);
  });

  it('another book opened meanwhile does not start by itself', async () => {
    const { drive, b } = await unread();
    const read = drive.hold('get');
    void b.controller.togglePlay();
    await settle();
    await b.open(OTHER);
    await vi.advanceTimersByTimeAsync(3_000);
    read.release();
    await settle();
    expect(b.player.calls).not.toContain('play');
    expect(b.state()).toMatchObject({ bookId: OTHER, playing: false });
  });

  it('newer listening found, but its answer is slow: follows it first, never plays the old place', async () => {
    const { drive, b } = await unread({}, false);
    const read = drive.hold('get');
    const adopting = drive.hold('get');
    const playing = b.controller.togglePlay();
    await vi.advanceTimersByTimeAsync(1_500);
    read.release();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(adopting.held()).toBe(true);
    expect(b.player.calls).not.toContain('play');
    adopting.release();
    await playing;
    expect(b.player.calls).toContain(`load:${45 * MIN}`);
    expect(b.player.calls.at(-1)).toBe('play');
  });

  it('when that answer takes longer than a tap lasts, it follows and waits for the next tap', async () => {
    const { drive, b } = await unread({}, false);
    const read = drive.hold('get');
    const adopting = drive.hold('get');
    const playing = b.controller.togglePlay();
    await settle();
    read.release();
    await vi.advanceTimersByTimeAsync(6_000);
    await playing;
    expect(adopting.held()).toBe(true);
    adopting.release();
    await settle();
    expect(b.player.calls).not.toContain('play');
    expect(b.state()).toMatchObject({ playing: false, bookMs: 45 * MIN, awaitingDecision: false });
    await b.controller.togglePlay();
    expect(b.player.calls.at(-1)).toBe('play');
  });

  it('a browser that refuses to start after the wait starts at the next tap', async () => {
    const { drive, b } = await unread();
    const first = drive.hold('get');
    const refuse = vi.spyOn(b.player, 'play').mockRejectedValueOnce(new DOMException('no tap', 'NotAllowedError'));
    const refused = expect(b.controller.togglePlay()).rejects.toThrow('no tap');
    await vi.advanceTimersByTimeAsync(2_000);
    await refused;
    refuse.mockClear();
    void b.controller.togglePlay();
    expect(refuse).toHaveBeenCalledTimes(1); // inside the tap
    first.release();
    await settle();
  });

  it('with the setting off, Play does not look', async () => {
    const { b } = await unread({ followLastPosition: false });
    const opens = vi.spyOn(b.sync, 'open');
    await b.controller.togglePlay();
    expect(b.player.calls).toEqual(['play']);
    expect(opens).not.toHaveBeenCalled();
  });
});

describe('Play after a long pause (Plan 1.6 Task 0)', () => {
  /**
   * B followed A to 45 min, played to 46 and paused at 12:05, all of it in
   * Drive. Its last look at Drive was at 12:00.
   */
  async function paused(over: Partial<Settings> = {}) {
    const { drive, a, b } = await aAhead(over);
    if ((await b.open()).kind !== 'ok') {
      const { remote } = b.decision() as Extract<PendingOpenResult, { kind: 'other-device' }>;
      await b.controller.choose({ ...remote, record: remote });
    }
    await b.controller.togglePlay();
    b.player.tick(46 * MIN);
    at(125);
    b.player.handlers!.pause();
    await settle();
    expect(drive.record()).toMatchObject({ deviceId: 'b', bookPositionMs: 46 * MIN });
    b.controller.dismissMove();
    b.player.calls.length = 0;
    return { drive, a, b, reads: vi.spyOn(drive, 'get') };
  }
  /** A goes on from there to 55 min at 13:00; it is 15:00 now. */
  async function andMoved(over: Partial<Settings> = {}) {
    const w = await paused(over);
    w.a.settings.followLastPosition = true; // `over` is about B
    at(180);
    await w.a.controller.recheck();
    await w.a.listen(55 * MIN);
    expect(w.drive.record()).toMatchObject({ deviceId: 'a', bookPositionMs: 55 * MIN });
    at(300);
    w.reads.mockClear();
    return w;
  }

  it('from the lock screen: starts at the newer place, the old one is neither played nor saved', async () => {
    const { drive, b } = await andMoved();
    const puts = drive.puts.length;
    b.player.handlers!.play();
    await settle();
    expect(b.player.calls.indexOf(`load:${55 * MIN}`)).toBeGreaterThanOrEqual(0);
    expect(b.player.calls.indexOf(`load:${55 * MIN}`)).toBeLessThan(b.player.calls.indexOf('play'));
    expect(b.state()).toMatchObject({ playing: true, bookMs: 55 * MIN - 10_000 }); // the rewind after an hour
    expect(b.moved()).toMatchObject({ toMs: 55 * MIN, previous: { bookPositionMs: 46 * MIN } });
    expect(drive.puts).toHaveLength(puts);
    expect(drive.record()).toMatchObject({ deviceId: 'a', bookPositionMs: 55 * MIN, listenedAt: iso(180) });
  });

  it('nothing newer: plays from here after one read', async () => {
    const { b, reads } = await paused();
    at(300);
    await b.controller.togglePlay();
    expect(reads).toHaveBeenCalledTimes(1);
    expect(b.player.calls).toEqual([`seek:${46 * MIN - 10_000}`, 'play']);
  });

  it('Drive hanging: plays from here after 2 s', async () => {
    const { drive, b } = await paused();
    at(300);
    const read = drive.hold('get');
    const playing = b.controller.togglePlay();
    await vi.advanceTimersByTimeAsync(1_900);
    expect(read.held()).toBe(true);
    expect(b.player.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    await playing;
    expect(b.player.calls).toEqual([`seek:${46 * MIN - 10_000}`, 'play']);
    read.release();
    await settle();
    expect(b.state()).toMatchObject({ playing: true, bookMs: 46 * MIN - 10_000 });
  });

  it('offline: plays at once, without a read', async () => {
    const { b, reads } = await andMoved();
    vi.stubGlobal('navigator', { onLine: false });
    try {
      await b.controller.togglePlay(); // no timer runs here
    } finally {
      vi.unstubAllGlobals();
    }
    expect(b.player.calls).toEqual([`seek:${46 * MIN - 10_000}`, 'play']);
    expect(reads).not.toHaveBeenCalled();
  });

  it('paused for 60 s or less after a long listen: plays at once, without a read', async () => {
    const { b, reads } = await paused();
    at(126);
    void b.controller.togglePlay();
    expect(reads).not.toHaveBeenCalled();
    await settle();
    expect(b.state().playing).toBe(true);
    expect(reads).not.toHaveBeenCalled();
  });

  it('paused for a moment longer than 60 s: looks', async () => {
    const { b, reads } = await paused();
    vi.setSystemTime(START + 126 * MIN + 1);
    await b.controller.togglePlay();
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it('a look less than 60 s ago: no second read', async () => {
    const { b, reads } = await paused();
    at(300);
    await b.controller.recheck();
    expect(reads).toHaveBeenCalledTimes(1);
    vi.setSystemTime(START + 300 * MIN + 59_000);
    await b.controller.togglePlay();
    expect(b.player.calls.at(-1)).toBe('play');
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it('opened and never played: opening was the look, for 60 s', async () => {
    for (const [sec, looks] of [[59, 0], [61, 1]] as const) {
      const { drive, b } = await aAhead();
      await b.open();
      const reads = vi.spyOn(drive, 'get');
      vi.setSystemTime(START + 120 * MIN + sec * 1000);
      await b.controller.togglePlay();
      expect(reads).toHaveBeenCalledTimes(looks);
      expect(b.state().playing).toBe(true);
    }
  });

  it('opened from the local copy: Play looks, although another book was looked up just before', async () => {
    const { drive, b, reads } = await paused();
    at(300);
    await b.open(OTHER);
    b.net.offline = true;
    await b.open();
    b.net.offline = false;
    reads.mockClear();
    await b.controller.togglePlay();
    expect(reads.mock.calls).toEqual([[`progress/${BOOK}.json`]]);
    expect(drive.record().bookPositionMs).toBe(46 * MIN);
  });

  it('a look whose newer place could not be loaded does not count', async () => {
    const { drive, b } = await paused();
    // A second window of this device went further.
    const there = { ...drive.record(), bookPositionMs: 55 * MIN, partOffsetMs: 25 * MIN, partFileId: `${BOOK}-p2`, listenedAt: iso(200), updatedAt: iso(200) };
    await drive.put(`progress/${BOOK}.json`, JSON.stringify(there));
    at(300);
    b.player.failLoad = true;
    await b.controller.recheck();
    expect(b.state()).toMatchObject({ bookMs: 46 * MIN, awaitingDecision: false });
    b.player.failLoad = false;
    await b.controller.togglePlay();
    expect(b.player.calls).toContain(`load:${55 * MIN}`);
    expect(b.player.calls.at(-1)).toBe('play');
  });

  it('with the setting off, Play does not look', async () => {
    const { b, reads } = await andMoved({ followLastPosition: false });
    await b.controller.togglePlay();
    expect(reads).not.toHaveBeenCalled();
    expect(b.player.calls).toEqual([`seek:${46 * MIN - 10_000}`, 'play']);
  });

  /** Drive hangs, and the browser refuses to start after the 2 s. */
  async function refused() {
    const w = await paused();
    at(300);
    const read = w.drive.hold('get');
    const play = vi.spyOn(w.b.player, 'play').mockRejectedValueOnce(new DOMException('no tap', 'NotAllowedError'));
    const refusal = expect(w.b.controller.togglePlay()).rejects.toThrow('no tap');
    await vi.advanceTimersByTimeAsync(2_000);
    await refusal;
    play.mockClear();
    w.reads.mockClear();
    return { ...w, read, play };
  }

  it('refused by the browser after the look: the next Play starts at once', async () => {
    const { b, read, play, reads } = await refused();
    void b.controller.togglePlay();
    expect(play).toHaveBeenCalledTimes(1); // inside the tap
    expect(reads).not.toHaveBeenCalled();
    read.release();
    await settle();
  });

  it('refused, then left for hours: Play looks again', async () => {
    const { a, b, read } = await refused();
    read.release();
    await settle();
    at(360);
    await a.controller.recheck();
    await a.listen(55 * MIN);
    at(600);
    await b.controller.togglePlay();
    expect(b.player.calls).toContain(`load:${55 * MIN}`);
    expect(b.player.calls.at(-1)).toBe('play');
  });
});

describe('a rewind that was never played is not listening (Plan 1.6 Task 0)', () => {
  const noTap = () => new DOMException('no tap', 'NotAllowedError');

  /**
   * B paused at 46 min; by 15:00 A is at 55 min in Drive, or B is still the
   * newest (`moved` false). The browser refuses B's first start.
   */
  async function away(moved = true) {
    const { drive, a, b } = await aAhead();
    await b.open();
    await b.controller.togglePlay();
    b.player.tick(46 * MIN);
    at(125);
    b.player.pause();
    await settle();
    b.controller.dismissMove();
    if (moved) {
      at(180);
      await a.controller.recheck();
      await a.listen(55 * MIN);
    }
    at(300);
    b.player.calls.length = 0;
    return { drive, a, b, before: structuredClone(drive.record()) };
  }

  it('refused with newer listening behind a hanging read: follows it, Drive keeps it', async () => {
    const { drive, b, before } = await away();
    const read = drive.hold('get');
    vi.spyOn(b.player, 'play').mockRejectedValueOnce(noTap());
    const refusal = expect(b.controller.togglePlay()).rejects.toThrow('no tap');
    await vi.advanceTimersByTimeAsync(2_000);
    await refusal;
    expect(b.player.calls).toEqual([`seek:${46 * MIN - 10_000}`]);
    read.release();
    await settle();
    expect(drive.record()).toEqual(before);
    expect(b.state()).toMatchObject({ playing: false, bookMs: 55 * MIN, awaitingDecision: false });
    expect(b.moved()).toMatchObject({ toMs: 55 * MIN, previous: { bookPositionMs: 46 * MIN } });
    // Later saves are about the followed place.
    b.controller.setSpeed(2);
    await b.controller.saveNow();
    await settle();
    expect(drive.record()).toMatchObject({ speed: 2, bookPositionMs: 55 * MIN, listenedAt: iso(180) });
  });

  it.each([true, false])('refused after the look (newer place followed: %s), then the page hides: writes nothing', async (moved) => {
    const { drive, b, before } = await away(moved);
    const puts = drive.puts.length;
    vi.spyOn(b.player, 'play').mockRejectedValueOnce(noTap());
    await expect(b.controller.togglePlay()).rejects.toThrow('no tap');
    await b.controller.saveIfChanged();
    await settle();
    expect(drive.puts).toHaveLength(puts);
    expect(drive.record()).toEqual(before);
    // Any other save keeps the place and its time.
    b.controller.setSpeed(2);
    await b.controller.saveNow();
    await settle();
    const { bookPositionMs, listenedAt } = before;
    expect(drive.record()).toMatchObject({ deviceId: 'b', speed: 2, bookPositionMs, listenedAt });
    // Rewound already: the next Play does not rewind again, and what it plays counts.
    await b.controller.togglePlay();
    expect(b.player.calls.filter((c) => c.startsWith('seek:'))).toHaveLength(1);
    b.player.tick(bookPositionMs - 5_000);
    b.player.pause();
    await settle();
    expect(drive.record()).toMatchObject({ deviceId: 'b', bookPositionMs: bookPositionMs - 5_000, listenedAt: iso(300) });
  });

  for (const refuses of [true, false]) {
    it(`the page hides and Drive answers while the start is pending, then ${refuses ? 'refused' : 'it starts'}: follows`, async () => {
      const { drive, b, before } = await away();
      const read = drive.hold('get');
      let end!: () => void;
      vi.spyOn(b.player, 'play').mockImplementationOnce(async () => {
        await new Promise<void>((r) => (end = r));
        if (refuses) throw noTap();
        b.player.emit('playing');
      });
      const outcome = b.controller.togglePlay().then(() => 'started', () => 'refused');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(b.player.calls).toEqual([`seek:${46 * MIN - 10_000}`]);
      await b.controller.saveIfChanged();
      read.release();
      await settle();
      expect(b.state().bookMs).toBe(55 * MIN);
      end();
      expect(await outcome).toBe(refuses ? 'refused' : 'started');
      await settle();
      expect(drive.record()).toEqual(before);
      expect(b.state()).toMatchObject({ playing: !refuses, bookMs: 55 * MIN });
    });
  }

  it.each(['before the refused Play', 'after it'])('a place sought while paused, %s, is kept and saved', async (when) => {
    const { drive, b } = await away();
    const read = drive.hold('get');
    if (when === 'before the refused Play') await b.controller.seekBook(20 * MIN);
    vi.spyOn(b.player, 'play').mockRejectedValueOnce(noTap());
    const refusal = expect(b.controller.togglePlay()).rejects.toThrow('no tap');
    await vi.advanceTimersByTimeAsync(2_000);
    await refusal;
    if (when === 'after it') await b.controller.seekBook(20 * MIN);
    read.release();
    await settle();
    await b.controller.saveIfChanged();
    await settle();
    expect(drive.record()).toMatchObject({ deviceId: 'b', bookPositionMs: 20 * MIN });
    expect(Math.abs(b.state().bookMs - 20 * MIN)).toBeLessThanOrEqual(10_000);
  });

  it('refused twice in a row: the third Play still starts at once', async () => {
    const { drive, b } = await away();
    const read = drive.hold('get');
    const play = vi.spyOn(b.player, 'play').mockRejectedValueOnce(noTap()).mockRejectedValueOnce(noTap());
    const refusal = expect(b.controller.togglePlay()).rejects.toThrow('no tap');
    await vi.advanceTimersByTimeAsync(2_000);
    await refusal;
    await expect(b.controller.togglePlay()).rejects.toThrow('no tap');
    play.mockClear();
    void b.controller.togglePlay();
    expect(play).toHaveBeenCalledTimes(1); // inside the tap
    read.release();
    await settle();
  });
});

describe('a read that never ends (R22)', () => {
  it('open gives up after 15 s at the local place, and the late reply changes nothing', async () => {
    const { drive, b } = await aAhead();
    const read = drive.hold('get');
    const opening = b.open();
    await vi.advanceTimersByTimeAsync(14_900);
    expect(b.state().awaitingDecision).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(await opening).toMatchObject({ kind: 'ok', record: { bookPositionMs: 5 * MIN } });
    expect(b.state()).toMatchObject({ bookMs: 5 * MIN, awaitingDecision: false });
    expect(vi.getTimerCount()).toBe(0);
    const before = structuredClone(b.kv.map);
    read.release();
    await settle();
    expect(b.state().bookMs).toBe(5 * MIN);
    expect(b.kv.map).toEqual(before);
    // Another look works, and follows.
    await b.controller.recheck();
    expect(b.state().bookMs).toBe(45 * MIN);
  });

  it('another book opens at once meanwhile, and the same one again after it', async () => {
    const { drive, b } = await aAhead();
    drive.hold('get');
    const first = b.open();
    await settle();
    expect((await b.open(OTHER)).kind).toBe('none');
    const back = b.open();
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await first).kind).toBe('superseded');
    expect((await back).kind).toBe('ok');
    expect(b.state().bookMs).toBe(45 * MIN);
  });

  it('the read before an answer hangs: the answer is recorded here and the gate opens', async () => {
    const { drive, b } = await aAhead();
    const read = drive.hold('get');
    const opening = b.open();
    await settle();
    drive.hold('get');
    read.release();
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await opening).kind).toBe('ok');
    expect(b.state()).toMatchObject({ bookMs: 45 * MIN, awaitingDecision: false });
  });

  it("a flush whose read hangs does not hold up another book's answer for good", async () => {
    const { drive, b } = await aAhead();
    drive.hold('get');
    void b.sync.save({ bookId: OTHER, partFileId: `${OTHER}-p1`, partOffsetMs: 1, bookPositionMs: 1, speed: 1, finished: false });
    await settle();
    const opening = b.open();
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await opening).kind).toBe('ok');
    expect(b.state().bookMs).toBe(45 * MIN);
    await b.sync.flush();
    expect(drive.record(OTHER).bookPositionMs).toBe(1); // still queued then, and sent now
  });
});

describe('a look that finds nothing new (R21)', () => {
  it('never disables Play, changes nothing and writes nothing', async () => {
    const { drive, b } = await aAhead();
    await b.open();
    const puts = drive.puts.length;
    b.player.calls.length = 0;
    const states: ControllerState[] = [];
    const stop = b.controller.state.subscribe((s) => states.push(s));
    const read = drive.hold('get');
    const looking = b.controller.recheck();
    await settle();
    read.release();
    await looking;
    await b.controller.saveIfChanged();
    await settle();
    stop();
    expect(states).toHaveLength(1); // the one on subscribing
    expect(drive.puts).toHaveLength(puts);
    expect(b.player.calls).toEqual([]);
  });
});

describe('Play while a look is still running (R24)', () => {
  /** B is paused at A's 45 min; a look has just started and its read is held. */
  async function looking(move = true) {
    const { drive, a, b } = await aAhead();
    await b.open();
    b.controller.dismissMove();
    at(125);
    if (move) await a.listen(50 * MIN);
    const read = drive.hold('get');
    const look = b.controller.recheck();
    await settle();
    expect(read.held()).toBe(true);
    b.player.calls.length = 0;
    return { drive, b, read, look, opens: vi.spyOn(b.sync, 'open') };
  }
  const starts = (b: ReturnType<typeof newDevice>) => b.player.calls.filter((c) => c === 'play').length;

  it('follows the newer place, then plays, without a second read', async () => {
    const { drive, b, read, opens } = await looking();
    const playing = b.controller.togglePlay();
    await vi.advanceTimersByTimeAsync(400);
    expect(starts(b)).toBe(0);
    read.release();
    await playing;
    await settle();
    expect(b.player.calls.indexOf(`load:${50 * MIN}`)).toBeGreaterThanOrEqual(0);
    expect(b.player.calls.indexOf(`load:${50 * MIN}`)).toBeLessThan(b.player.calls.indexOf('play'));
    expect(starts(b)).toBe(1);
    expect(b.moved()).toMatchObject({ toMs: 50 * MIN });
    expect(drive.record()).toMatchObject({ deviceId: 'a', bookPositionMs: 50 * MIN });
    expect(opens).not.toHaveBeenCalled();
  });

  it('a look that hangs: plays after 2 s', async () => {
    const { b, read, look, opens } = await looking();
    const playing = b.controller.togglePlay();
    await vi.advanceTimersByTimeAsync(1_900);
    expect(starts(b)).toBe(0);
    await vi.advanceTimersByTimeAsync(100);
    await playing;
    expect(starts(b)).toBe(1);
    expect(opens).not.toHaveBeenCalled();
    read.release();
    await look;
    b.player.pause();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a look that finds nothing new: plays as soon as it ends, once for a double tap', async () => {
    const { b, read, opens } = await looking(false);
    const taps = [b.controller.togglePlay(), b.controller.togglePlay()];
    await vi.advanceTimersByTimeAsync(300);
    expect(starts(b)).toBe(0);
    read.release();
    await settle(); // no time passes
    await Promise.all(taps);
    expect(starts(b)).toBe(1);
    expect(b.state().playing).toBe(true);
    expect(opens).not.toHaveBeenCalled();
  });
});

/**
 * N2: an upload may never end. The answer is stored and queued here first, so
 * the book opens; uploads still go one at a time, and a waiting one looks at
 * Drive again before it writes.
 */
describe('an upload that never ends (N2)', () => {
  /** The gate is open and Play plays, with the hung upload still on its way. */
  async function plays(b: ReturnType<typeof newDevice>, ms: number) {
    expect(b.state()).toMatchObject({ bookMs: ms, awaitingDecision: false });
    expect(b.decision()).toBeNull();
    await b.controller.togglePlay();
    await settle();
    expect(b.state().playing).toBe(true);
  }
  const queued = (b: ReturnType<typeof newDevice>, bookId = BOOK) => b.kv.map.has(`syncq/progress/${bookId}.json`);

  /** The other book's upload hangs, ahead of anything this one has queued. */
  async function otherHangs(drive: Drive, b: ReturnType<typeof newDevice>) {
    const key = `syncq/progress/${BOOK}.json`;
    const mine = b.kv.map.get(key);
    b.kv.map.delete(key); // the flush goes in key order
    const put = drive.hold('put');
    void b.sync.save({ bookId: OTHER, partFileId: `${OTHER}-p1`, partOffsetMs: 1, bookPositionMs: 1, speed: 1, finished: false });
    await settle();
    expect(put.held()).toBe(true);
    if (mine) b.kv.map.set(key, mine);
    return put;
  }

  /** B listened to 6 min offline at 11:30, after A's 45 at 11:00. */
  async function bNewer() {
    const w = await aAhead();
    at(90);
    w.b.net.offline = true;
    await w.b.sync.save({ bookId: BOOK, partFileId: `${BOOK}-p1`, partOffsetMs: 6 * MIN, bookPositionMs: 6 * MIN, speed: 1, finished: false });
    await settle();
    w.b.net.offline = false;
    at(120);
    return w;
  }

  it("the answer's own: the book opens, plays on, and Drive ends at the last place heard", async () => {
    const { drive, b } = await bNewer();
    const put = drive.hold('put');
    const opening = b.open();
    await settle();
    expect(put.held()).toBe(true);
    expect((await opening).kind).toBe('ok');
    await plays(b, 6 * MIN);
    b.player.tick(8 * MIN);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(b.local().bookPositionMs).toBe(8 * MIN);
    expect(drive.record().bookPositionMs).toBe(45 * MIN);
    expect(drive.puts).toHaveLength(2); // nothing overtakes the upload under way
    put.release();
    await settle();
    expect(drive.record()).toMatchObject({ bookPositionMs: 8 * MIN, deviceId: 'b' });
    expect(drive.record().pendingConflict).toBeUndefined();
    expect(queued(b)).toBe(false);
  });

  it('opened again meanwhile, it is not asked or moved again', async () => {
    const { drive, b } = await bNewer();
    drive.hold('put');
    void b.open();
    await settle();
    void b.open(OTHER);
    await settle();
    void b.open();
    await settle();
    await plays(b, 6 * MIN);
    expect(b.moved()).toBeNull();
  });

  for (const newer of ['here', 'there'] as const) {
    it(`a flush of this book, the newest listening ${newer}: opens there, and the late upload does not win`, async () => {
      const { drive, a, b } = await bNewer();
      if (newer === 'there') {
        at(100);
        await a.listen(50 * MIN);
        at(120);
      }
      const place = newer === 'here' ? 6 * MIN : 50 * MIN;
      const put = drive.hold('put');
      void b.sync.flush(); // about to write both places as a conflict
      await settle();
      expect(put.held()).toBe(true);
      void b.open();
      await settle();
      await plays(b, place);
      const heard = place + 2 * MIN;
      b.player.tick(heard);
      await vi.advanceTimersByTimeAsync(20_000);
      put.release();
      await settle();
      expect(b.state()).toMatchObject({ playing: true, bookMs: heard, awaitingDecision: false });
      expect(b.decision()).toBeNull();
      expect(drive.record()).toMatchObject({ bookPositionMs: heard, deviceId: 'b' });
      expect(drive.record().pendingConflict).toBeUndefined();
      expect(b.local()).toMatchObject({ bookPositionMs: heard });
      expect(b.local().pendingConflict).toBeUndefined();
    });
  }

  it('followed, then closed without listening: the late upload of the old place is put right', async () => {
    const { drive, a, b } = await aAhead();
    drive.files.delete(`progress/${BOOK}.json`);
    const put = drive.hold('put');
    void b.sync.save({ bookId: BOOK, partFileId: `${BOOK}-p1`, partOffsetMs: 6 * MIN, bookPositionMs: 6 * MIN, speed: 1, finished: false });
    await settle();
    expect(put.held()).toBe(true); // over an empty Drive
    at(130);
    await a.listen(50 * MIN);
    at(140);
    void b.open();
    await settle();
    expect(b.state()).toMatchObject({ bookMs: 50 * MIN, awaitingDecision: false });
    put.release();
    await settle();
    expect(drive.record()).toMatchObject({ bookPositionMs: 50 * MIN });
    const relaunched = newDevice(drive, 'b', {}, b.kv);
    await relaunched.open();
    expect(relaunched.state().bookMs).toBe(50 * MIN);
  });

  it('an upload that landed over newer listening elsewhere is put right by that device', async () => {
    const { drive, a, b } = await bNewer();
    at(100);
    await a.listen(50 * MIN);
    at(120);
    const put = drive.hold('put');
    void b.sync.flush();
    await settle();
    expect(put.held()).toBe(true);
    void b.open(); // follows 50
    await settle();
    expect(b.state().bookMs).toBe(50 * MIN);
    at(130);
    await a.listen(56 * MIN); // the held upload will land over this
    put.release();
    await settle();
    await a.open();
    await settle();
    expect(a.state().bookMs).toBe(56 * MIN);
    expect(drive.record()).toMatchObject({ bookPositionMs: 56 * MIN });
    await b.controller.recheck();
    expect(b.state().bookMs).toBe(56 * MIN);
  });

  for (const newer of ['here', 'there'] as const) {
    it(`another book's, the newest listening ${newer}`, async () => {
      const { drive, b } = newer === 'here' ? await bNewer() : await aAhead();
      const put = await otherHangs(drive, b);
      void b.open();
      await settle();
      await plays(b, newer === 'here' ? 6 * MIN : 45 * MIN);
      put.release();
      await settle();
      expect(drive.record(OTHER).bookPositionMs).toBe(1);
    });
  }

  it('an answer that waited looks again: newer listening elsewhere is not covered', async () => {
    const { drive, a, b } = await bNewer();
    const put = await otherHangs(drive, b);
    void b.open();
    await settle();
    expect(b.state()).toMatchObject({ bookMs: 6 * MIN, awaitingDecision: false });
    at(130);
    await a.listen(55 * MIN);
    at(140);
    put.release();
    await settle();
    expect(drive.record()).toMatchObject({ bookPositionMs: 55 * MIN });
    expect(b.state()).toMatchObject({ bookMs: 55 * MIN, awaitingDecision: false }); // and followed
  });

  it('while playing: the answer is stored, and the book can be paused, left and opened again', async () => {
    const { drive, b } = await bPlaysOverA();
    await b.controller.saveNow();
    const put = drive.hold('put');
    await settle();
    expect(put.held()).toBe(true);
    b.player.tick(8 * MIN);
    b.player.pause();
    await settle();
    void b.open(OTHER);
    await settle();
    expect(b.state()).toMatchObject({ bookId: OTHER, awaitingDecision: false });
    void b.open();
    await settle();
    await plays(b, 8 * MIN);
    put.release();
    await settle();
    expect(drive.record()).toMatchObject({ bookPositionMs: 8 * MIN, deviceId: 'b' });
    expect(drive.record().pendingConflict).toBeUndefined();
  });

  it('an upload that fails in the end leaves the answer queued', async () => {
    const { drive, b } = await bNewer();
    const put = drive.hold('put');
    void b.sync.flush();
    await settle();
    void b.open();
    await settle();
    expect(b.state()).toMatchObject({ bookMs: 6 * MIN, awaitingDecision: false });
    const real = drive.files.set;
    drive.files.set = () => {
      drive.files.set = real;
      throw new DriveApiError(400, 'bad request');
    };
    put.release();
    await settle();
    await b.sync.flush();
    expect(drive.record()).toMatchObject({ bookPositionMs: 6 * MIN, deviceId: 'b' });
    expect(drive.record().pendingConflict).toBeUndefined();
  });
});

describe('Undo is stored before Drive is asked', () => {
  it('closed while Drive is slow: the next launch resumes there, and tells Drive', async () => {
    const { drive, b } = await aAhead();
    await b.open();
    expect(b.state().bookMs).toBe(45 * MIN);
    at(121);
    const read = drive.hold('get');
    void b.controller.undoMove();
    await settle();
    expect(read.held()).toBe(true);
    // Closed here: only what is stored is left.
    const relaunched = newDevice(drive, 'b', {}, Object.assign(new Kv(), { map: structuredClone(b.kv.map) }));
    await relaunched.open();
    expect(relaunched.state().bookMs).toBe(5 * MIN);
    await relaunched.sync.flush();
    expect(drive.record()).toMatchObject({ bookPositionMs: 5 * MIN, deviceId: 'b', listenedAt: iso(121) });
  });

  it('a finished mark still queued goes along', async () => {
    const { drive, b } = await aAhead();
    await b.open();
    b.net.offline = true;
    await b.sync.setFinished(BOOK, true);
    await b.controller.undoMove();
    b.net.offline = false;
    await b.sync.flush();
    expect(drive.record()).toMatchObject({ bookPositionMs: 5 * MIN, finished: true });
  });
});

/** Found by the independent review of R16 and N2: places lost through uploads that land late. */
describe('a late upload buries a place', () => {
  const progress = `progress/${BOOK}.json`;
  const off = { followLastPosition: false };

  for (const offline of [false, true]) {
    it(`marked finished ${offline ? 'offline' : 'online'} while Drive holds a conflict headed by this device's older place: the newest stays`, async () => {
      const drive = new Drive();
      const b = newDevice(drive, 'b');
      const a = newDevice(drive, 'a', off);
      await b.open();
      await b.listen(10 * MIN);
      a.net.offline = true;
      at(1);
      await a.open();
      await a.listen(57 * MIN);
      at(2);
      const late = drive.hold('put');
      a.net.offline = false;
      void a.sync.flush(); // B's 10 with A's 57
      await settle();
      at(3);
      await b.listen(47 * MIN);
      late.release();
      await settle();
      expect(drive.record()).toMatchObject({ bookPositionMs: 10 * MIN, deviceId: 'b' });
      await b.open(OTHER);
      at(4);
      b.net.offline = offline;
      await b.sync.setFinished(BOOK, true);
      b.net.offline = false;
      await b.sync.flush();
      await settle();
      expect(b.local()).toMatchObject({ bookPositionMs: 47 * MIN, finished: true });
      const b2 = newDevice(drive, 'b', {}, b.kv);
      await b2.open();
      await settle();
      expect(b2.state().bookMs).toBe(47 * MIN);
      expect(drive.record()).toMatchObject({ bookPositionMs: 47 * MIN, finished: true });
    });
  }

  for (const follow of [true, false]) {
    it(`a conflict overwritten before anyone answered it is still a question, setting ${follow ? 'on' : 'off'}`, async () => {
      const drive = new Drive();
      const a = newDevice(drive, 'a', off);
      await a.open();
      await a.listen(8 * MIN);
      const b = newDevice(drive, 'b', { followLastPosition: follow });
      b.net.offline = true;
      at(5);
      await b.sync.save({ bookId: BOOK, partFileId: `${BOOK}-p2`, partOffsetMs: 20 * MIN, bookPositionMs: 50 * MIN, speed: 1, finished: false });
      await settle(); // its flush finds no connection
      b.net.offline = false;
      const late = drive.hold('put');
      at(3);
      void a.listen(20 * MIN);
      await settle();
      expect(late.held()).toBe(true);
      at(6);
      await b.sync.flush(); // A's 8 with B's 50
      expect(drive.record().pendingConflict).toHaveLength(1);
      late.release(); // A's 20 over it
      await settle();
      expect(drive.record()).toMatchObject({ bookPositionMs: 20 * MIN });
      expect(drive.record().pendingConflict).toBeUndefined();
      const b2 = newDevice(drive, 'b', { followLastPosition: follow }, b.kv);
      await b2.open();
      await settle();
      if (follow) {
        expect(b2.state()).toMatchObject({ bookMs: 50 * MIN, awaitingDecision: false });
        expect(drive.record()).toMatchObject({ bookPositionMs: 50 * MIN, deviceId: 'b' });
      } else {
        const d = b2.decision();
        expect(d?.kind === 'conflict' && d.entries.map((e) => e.bookPositionMs)).toEqual([50 * MIN, 20 * MIN]);
      }
    });
  }

  it("setting off: with Drive's record the newer one, this device's own place is still offered", async () => {
    const drive = new Drive();
    const a = newDevice(drive, 'a', off);
    await a.open();
    await a.listen(8 * MIN);
    const b = newDevice(drive, 'b', off);
    b.net.offline = true;
    at(5);
    await b.sync.save({ bookId: BOOK, partFileId: `${BOOK}-p2`, partOffsetMs: 20 * MIN, bookPositionMs: 50 * MIN, speed: 1, finished: false });
    await settle();
    b.net.offline = false;
    const late = drive.hold('put');
    at(6);
    void a.listen(20 * MIN);
    await settle();
    await b.sync.flush();
    expect(drive.record().pendingConflict).toHaveLength(1);
    late.release();
    await settle();
    const b2 = newDevice(drive, 'b', off, b.kv);
    await b2.open();
    const d = b2.decision();
    expect(d?.kind === 'conflict' && d.entries.map((e) => e.bookPositionMs)).toEqual([20 * MIN, 50 * MIN]);
  });

  it('an old window that saved over the pending place does not hide it', async () => {
    const drive = new Drive();
    const b = newDevice(drive, 'b');
    const place = (ms: number, min: number, id: string) => ({ bookPositionMs: ms, partFileId: `${BOOK}-p${ms < 30 * MIN ? 1 : 2}`, partOffsetMs: ms % (30 * MIN), deviceId: id, deviceName: id, listenedAt: iso(min) });
    const rec = (ms: number, min: number, id: string) => ({ ...place(ms, min, id), schemaVersion: 1 as const, bookId: BOOK, speed: 1, finished: false, updatedAt: iso(min) });
    b.kv.map.set(`progress/${BOOK}`, { ...rec(20 * MIN, 1, 'b'), pendingConflict: [place(50 * MIN, 9, 'b'), place(8 * MIN, 2, 'a')] });
    b.kv.map.set(`syncbase/progress/${BOOK}.json`, 'conflict');
    await drive.put(progress, JSON.stringify(rec(30 * MIN, 5, 'a')));
    at(10);
    await b.open();
    await settle();
    expect(b.state().bookMs).toBe(50 * MIN);
    expect(drive.record().bookPositionMs).toBe(50 * MIN);
  });

  it('followed while a finished mark hangs, whose reply is then lost: the followed place stays', async () => {
    const drive = new Drive();
    const a = newDevice(drive, 'a');
    const b = newDevice(drive, 'b');
    await a.open();
    await a.listen(6 * MIN);
    await a.open(OTHER);
    await b.open();
    at(1);
    let lose!: (e: Error) => void;
    let sent = '';
    const put = drive.put.bind(drive);
    drive.put = (_name, text) => {
      sent = text;
      return new Promise((_, reject) => (lose = reject));
    };
    await a.sync.setFinished(BOOK, true);
    await settle();
    drive.put = put;
    at(2);
    await b.listen(40 * MIN);
    at(3);
    void a.open();
    await settle();
    expect(a.state()).toMatchObject({ bookMs: 40 * MIN, awaitingDecision: false });
    await put(progress, sent); // it lands over B's place
    lose(new TypeError('Failed to fetch'));
    await settle();
    await a.sync.flush();
    await settle();
    const a2 = newDevice(drive, 'a', {}, a.kv);
    at(4);
    await a2.open();
    await settle();
    expect(a2.state().bookMs).toBe(40 * MIN);
    expect(drive.record()).toMatchObject({ bookPositionMs: 40 * MIN, finished: true });
  });
});

it('an answer that lands late does not count as compared with what open() saw since', async () => {
  const { drive, b } = await aAhead();
  expect((await b.sync.open(BOOK)).kind).toBe('other-device');
  const put = drive.hold('put');
  void b.sync.resolve(BOOK, { bookPositionMs: 20 * MIN, partFileId: `${BOOK}-p1`, partOffsetMs: 20 * MIN, deviceId: 'b' }, { listenedAt: iso(120) });
  await settle();
  expect(put.held()).toBe(true);
  await drive.put(`progress/${BOOK}.json`, JSON.stringify({ ...drive.record(), bookPositionMs: 40 * MIN, partOffsetMs: 10 * MIN, listenedAt: iso(125), updatedAt: iso(125) }));
  const seen = await b.sync.open(BOOK);
  if (seen.kind !== 'other-device') throw new Error(seen.kind);
  put.release();
  await settle();
  await expect(b.sync.adopt(seen.remote)).rejects.toBeInstanceOf(RemoteMovedError);
});

it('a finished mark made while Undo waits for Drive is kept', async () => {
  const { drive, b } = await aAhead();
  await b.open();
  at(121);
  const read = drive.hold('get');
  const undoing = b.controller.undoMove();
  await settle();
  expect(read.held()).toBe(true);
  await b.sync.setFinished(BOOK, true);
  read.release();
  await undoing;
  await settle();
  expect(drive.record()).toMatchObject({ bookPositionMs: 5 * MIN, finished: true });
});

it("newest listening near another device's place in an unanswered conflict wins, also before a flush (N1)", async () => {
  const drive = new Drive();
  const place = (min: number, time: number, id: string) => ({ bookPositionMs: min * MIN, partFileId: `${BOOK}-p1`, partOffsetMs: min * MIN, deviceId: id, deviceName: id, listenedAt: iso(time) });
  const rec = (min: number, time: number, id: string) => ({ ...place(min, time, id), schemaVersion: 1 as const, bookId: BOOK, speed: 1, finished: false, updatedAt: iso(time) });
  await drive.put(`progress/${BOOK}.json`, JSON.stringify({ ...rec(20, 20, 'b'), pendingConflict: [place(10, 14, 'a')] }));
  const c = newDevice(drive, 'c');
  c.net.offline = true;
  at(36);
  await c.sync.save({ bookId: BOOK, partFileId: `${BOOK}-p1`, partOffsetMs: 10 * MIN + 9_000, bookPositionMs: 10 * MIN + 9_000, speed: 1, finished: false });
  await settle();
  const c2 = newDevice(drive, 'c', {}, c.kv);
  at(40);
  await c2.open();
  await settle();
  expect(c2.state()).toMatchObject({ bookMs: 10 * MIN + 9_000, awaitingDecision: false });
  expect(c2.moved()).toBeNull();
  expect(drive.record()).toMatchObject({ bookPositionMs: 10 * MIN + 9_000, deviceId: 'c', listenedAt: iso(36) });
  expect(drive.record().pendingConflict).toBeUndefined();
});

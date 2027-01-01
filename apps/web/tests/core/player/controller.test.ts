/**
 * PlayerController tests (plan Task 13, step 1).
 *
 * The controller is driven through a fake `PlatformPlayer` and a fake
 * `SyncEngine`; time is faked so the 20 s save cadence and the sleep
 * timer can be exercised without real waiting. Book fixtures are two
 * 60 s parts with chapters at 0 s and 30 s.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IndexEntry } from '../../../src/core/library';
import { PlayerController, type ControllerDeps, type ControllerState } from '../../../src/core/player/controller';
import { DEFAULT_SETTINGS, type Settings } from '../../../src/core/player/rules';
import type { ConflictEntry, OpenResult, ProgressRecord } from '../../../src/core/sync/records';
import type { SyncEngine } from '../../../src/core/sync/syncEngine';
import { Timeline } from '../../../src/core/timeline';
import type { Book } from '../../../src/core/types';
import type { Nap } from '../../../src/core/player/nap';
import type {
  MediaMeta,
  PlatformPlayer,
  PlayerActionHandlers,
  PlaySource,
  PlayerState,
} from '../../../src/platform/types';

type SaveArg = Omit<
  ProgressRecord,
  'schemaVersion' | 'updatedAt' | 'deviceId' | 'deviceName' | 'pendingConflict'
>;

class FakePlayer {
  readonly loads: Array<{ sources: PlaySource[]; partIndex: number; offsetMs: number }> = [];
  readonly seeks: Array<{ partIndex: number; offsetMs: number }> = [];
  readonly rates: number[] = [];
  readonly volumes: number[] = [];
  playCalls = 0;
  pauseCalls = 0;
  canSetVolume = true;
  canFade?: boolean;
  state: PlayerState = 'idle';
  private readonly stateCbs = new Set<(s: PlayerState) => void>();
  private readonly positionCbs = new Set<(partIndex: number, offsetMs: number) => void>();

  async load(sources: PlaySource[], partIndex: number, offsetMs: number): Promise<void> {
    this.loads.push({ sources, partIndex, offsetMs });
  }
  async play(): Promise<void> {
    this.playCalls += 1;
    this.setState('playing');
  }
  pause(): void {
    this.pauseCalls += 1;
    this.setState('paused');
  }
  async seek(partIndex: number, offsetMs: number): Promise<void> {
    this.seeks.push({ partIndex, offsetMs });
  }
  setRate(rate: number): void {
    this.rates.push(rate);
  }
  setVolume(v: number): void {
    this.volumes.push(v);
  }
  readonly metadata: MediaMeta[] = [];
  handlers: PlayerActionHandlers | null = null;
  setMetadata(m: MediaMeta): void {
    this.metadata.push(m);
  }
  setActionHandlers(h: PlayerActionHandlers): void {
    this.handlers = h;
  }
  on(ev: 'position', cb: (partIndex: number, offsetMs: number) => void): () => void;
  on(ev: 'state', cb: (s: PlayerState) => void): () => void;
  on(ev: 'partEnded', cb: (partIndex: number) => void): () => void;
  on(ev: 'position' | 'state' | 'partEnded', cb: (...args: any[]) => void): () => void {
    if (ev === 'position') {
      const c = cb as (partIndex: number, offsetMs: number) => void;
      this.positionCbs.add(c);
      return () => {
        this.positionCbs.delete(c);
      };
    }
    if (ev === 'state') {
      const c = cb as (s: PlayerState) => void;
      this.stateCbs.add(c);
      return () => {
        this.stateCbs.delete(c);
      };
    }
    return () => {
      /* partEnded: the controller does not subscribe to it */
    };
  }

  // Test helpers — mimic the real player's event emission.
  setState(s: PlayerState): void {
    this.state = s;
    for (const cb of [...this.stateCbs]) cb(s);
  }
  emitPosition(partIndex: number, offsetMs: number): void {
    for (const cb of [...this.positionCbs]) cb(partIndex, offsetMs);
  }
}

class FakeSync {
  readonly saves: SaveArg[] = [];
  openResult: OpenResult = { kind: 'none' };
  async save(p: SaveArg): Promise<void> {
    this.saves.push(p);
  }
  async open(_bookId: string): Promise<OpenResult> {
    return this.openResult;
  }
  async answered(): Promise<void> {}
  later(_bookId: string, ms: number): string {
    return new Date(ms).toISOString();
  }
  lookFailed(): boolean {
    return false;
  }
}

function makeBook(): Book {
  return {
    id: 'book-1',
    kind: 'folder',
    title: 'Test Book',
    parts: [
      { fileId: 'p1', name: 'part1.m4b', ext: 'm4b', size: 1_000 },
      { fileId: 'p2', name: 'part2.m4b', ext: 'm4b', size: 1_000 },
    ],
    seriesId: null,
    seriesIndex: null,
    sidecars: {},
  };
}

function makeEntry(): IndexEntry {
  return {
    bookId: 'book-1',
    partsKey: 'p1|p2',
    meta: { title: 'Test Book' },
    parts: [
      { fileId: 'p1', durationMs: 60_000 },
      { fileId: 'p2', durationMs: 60_000 },
    ],
    chapters: [
      { title: 'Chapter 1', startMs: 0 },
      { title: 'Chapter 2', startMs: 30_000 },
    ],
    coverFileId: 'cover-1',
  };
}

function sourcesFor(_bookId: string, entry: IndexEntry): PlaySource[] {
  return entry.parts.map((p) => ({
    fileId: p.fileId,
    url: `https://app.test/stream/${p.fileId}?ext=m4b&size=1000`,
  }));
}

function makeRecord(over: Partial<ProgressRecord> = {}): ProgressRecord {
  // The file and offset belong to the time in the book, as in a real record.
  const { parts, chapters } = makeEntry();
  const { partIndex, offsetMs } = new Timeline(parts, chapters).locate(over.bookPositionMs ?? 0);
  return {
    schemaVersion: 1,
    bookId: 'book-1',
    partFileId: parts[partIndex]!.fileId,
    partOffsetMs: offsetMs,
    bookPositionMs: 0,
    speed: 1,
    finished: false,
    updatedAt: new Date().toISOString(),
    deviceId: 'device-1',
    deviceName: 'iPad',
    ...over,
  };
}

/** The prompt tests: the user is asked (plan 1.5). */
const ASK = { settings: { followLastPosition: false } };

function makeController(
  opts: {
    onFinished?: (bookId: string) => void;
    onExtended?: (leftMs: number) => void;
    onSlept?: (nap: Nap) => void;
    artworkFor?: (bookId: string) => Promise<string | null>;
    partsFor?: ControllerDeps['partsFor'];
    settings?: Partial<Settings>;
    bedtime?: () => number | null;
    onSleepOff?: () => void;
    edgesOf?: ControllerDeps['edgesOf'];
    waitsForScene?: () => boolean;
    onSceneStart?: ControllerDeps['onSceneStart'];
  } = {},
) {
  const player = new FakePlayer();
  const sync = new FakeSync();
  const settings: Settings = { ...DEFAULT_SETTINGS, ...opts.settings };
  const controller = new PlayerController({
    player: player as unknown as PlatformPlayer,
    sync: sync as unknown as SyncEngine,
    settings: () => settings,
    sourcesFor,
    onFinished: opts.onFinished,
    onExtended: opts.onExtended,
    onSlept: opts.onSlept,
    artworkFor: opts.artworkFor,
    partsFor: opts.partsFor,
    bedtime: opts.bedtime,
    onSleepOff: opts.onSleepOff,
    edgesOf: opts.edgesOf,
    waitsForScene: opts.waitsForScene,
    onSceneStart: opts.onSceneStart,
  });
  let latest: ControllerState | undefined;
  controller.state.subscribe((s) => {
    latest = s;
  });
  return {
    controller,
    player,
    sync,
    settings,
    state: (): ControllerState => {
      expect(latest).toBeDefined();
      return latest as ControllerState;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('PlayerController.open', () => {
  it('loads part 0 at offset 0 when there is no record', async () => {
    const { controller, player, state } = makeController();
    const result = await controller.open(makeBook(), makeEntry());
    expect(result.kind).toBe('none');
    expect(player.loads).toHaveLength(1);
    expect(player.loads[0].partIndex).toBe(0);
    expect(player.loads[0].offsetMs).toBe(0);
    expect(player.loads[0].sources.map((s) => s.fileId)).toEqual(['p1', 'p2']);
    expect(state()).toMatchObject({
      bookId: 'book-1',
      bookMs: 0,
      totalMs: 120_000,
      chapterIndex: 0,
      playing: false,
      speed: 1,
      sleepRemainingMs: null,
      awaitingDecision: false,
    });
  });

  it('applies the synced record position and speed', async () => {
    const { controller, player, sync, state } = makeController();
    sync.openResult = {
      kind: 'ok',
      record: makeRecord({ bookPositionMs: 65_000, speed: 1.5 }),
    };
    await controller.open(makeBook(), makeEntry());
    // locate(65 000) → part 1 at offset 5 000.
    expect(player.loads[0]).toMatchObject({ partIndex: 1, offsetMs: 5_000 });
    expect(player.rates).toContain(1.5);
    expect(state().bookMs).toBe(65_000);
    expect(state().chapterIndex).toBe(1);
  });

  it('passes a conflict OpenResult through without loading or seeking', async () => {
    const { controller, player, sync } = makeController(ASK);
    const record = makeRecord();
    const entries: ConflictEntry[] = [
      {
        bookPositionMs: 50_000,
        partFileId: 'p1',
        partOffsetMs: 50_000,
        deviceId: 'device-2',
        deviceName: 'Phone',
        listenedAt: new Date().toISOString(),
      },
    ];
    sync.openResult = { kind: 'conflict', record, entries };
    const result = await controller.open(makeBook(), makeEntry());
    expect(result).toEqual({ kind: 'conflict', record, entries });
    expect(player.loads).toHaveLength(0);
    expect(player.seeks).toHaveLength(0);
  });
});

describe('PlayerController multi-part skipping (Review Focus 3)', () => {
  it('skip(30 000) with 10 s left in part 0 lands on part 1 at 20 000', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    player.emitPosition(0, 50_000); // 10 s before the part boundary
    await controller.skip(30_000);
    expect(player.seeks).toEqual([{ partIndex: 1, offsetMs: 20_000 }]);
  });

  it('skip(-15 000) 5 s into part 1 lands on part 0 at duration0 - 10 000', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    player.emitPosition(1, 5_000); // book time 65 000
    await controller.skip(-15_000);
    expect(player.seeks).toEqual([{ partIndex: 0, offsetMs: 50_000 }]);
  });
});

describe('PlayerController finishing', () => {
  it('saves finished: true and fires onFinished when the last part ends', async () => {
    const onFinished = vi.fn();
    const { controller, player, sync } = makeController({ onFinished });
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    player.setState('ended');
    // Flush the markFinished → saveNow → sync.save microtask chain.
    await vi.advanceTimersByTimeAsync(0);
    expect(sync.saves).toHaveLength(1);
    expect(sync.saves[0]).toMatchObject({ bookId: 'book-1', finished: true });
    expect(onFinished).toHaveBeenCalledWith('book-1');
  });
});

describe('PlayerController opening and credits', () => {
  const edgesOf = () => ({ openingMs: 35_000, creditsMs: 10_000 });

  it('Play on a new book starts after the opening, and only sound makes that its place', async () => {
    const { controller, player, sync, state } = makeController({ edgesOf });
    await controller.open(makeBook(), makeEntry());
    expect(player.seeks).toEqual([]);
    player.play = async () => {};
    await controller.togglePlay();
    expect(player.seeks).toEqual([{ partIndex: 0, offsetMs: 35_000 }]);
    expect(state().bookMs).toBe(35_000);
    await controller.saveIfChanged();
    expect(sync.saves).toEqual([]);
    player.setState('playing');
    player.emitPosition(0, 35_250);
    await controller.saveNow();
    expect(sync.saves.at(-1)).toMatchObject({ bookPositionMs: 35_250 });
  });

  it('a place in the opening plays from there, and a rewind stops where the story starts', async () => {
    const { controller, player, sync } = makeController({ edgesOf });
    sync.openResult = { kind: 'ok', record: makeRecord({ bookPositionMs: 5_000 }) };
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    expect(player.seeks).toEqual([]);
    player.pause();
    await controller.seekBook(40_000);
    vi.advanceTimersByTime(2 * 3_600_000);
    await controller.togglePlay();
    expect(player.seeks.at(-1)).toEqual({ partIndex: 0, offsetMs: 35_000 });
  });

  it('when the sound comes to the credits the book goes to its end, and ends by itself', async () => {
    const onSlept = vi.fn();
    const { controller, player, sync, state } = makeController({ edgesOf, onSlept });
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'endOfChapter' });
    player.emitPosition(1, 49_900);
    const { length } = player.seeks;
    player.emitPosition(1, 50_150);
    player.emitPosition(1, 50_400); // on its way there
    await vi.advanceTimersByTimeAsync(0);
    expect(player.seeks.slice(length)).toEqual([{ partIndex: 1, offsetMs: 59_700 }]);
    expect([player.pauseCalls, onSlept.mock.calls.length, state().sleep]).toEqual([0, 1, null]);
    player.setState('ended');
    await vi.advanceTimersByTimeAsync(0);
    expect(sync.saves.at(-1)).toMatchObject({ finished: true, bookPositionMs: 119_700 });
  });

  it('who goes to the credits hears them, and a paused book never ends', async () => {
    const { controller, player } = makeController({ edgesOf });
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    player.emitPosition(1, 40_000);
    player.emitPosition(1, 52_000); // a skip, told before it is known to have arrived
    await controller.seekBook(115_000);
    player.emitPosition(1, 55_250);
    await controller.seekBook(109_900);
    player.pause();
    const { length } = player.seeks;
    player.emitPosition(1, 50_100);
    await vi.advanceTimersByTimeAsync(0);
    expect(player.seeks).toHaveLength(length);
  });
});

describe('PlayerController progress saving', () => {
  it('saves every 20 s while playing, on pause, and on chapter change', async () => {
    const { controller, player, sync } = makeController();
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay(); // play
    vi.advanceTimersByTime(60_000);
    expect(sync.saves).toHaveLength(3); // t = 20 s, 40 s, 60 s
    await controller.togglePlay(); // pause → one more
    expect(sync.saves).toHaveLength(4);
    player.emitPosition(0, 31_000); // chapter 0 → 1 → one more
    expect(sync.saves).toHaveLength(5);
    expect(sync.saves[4]).toMatchObject({ bookPositionMs: 31_000, finished: false });
  });

  it('saveNow writes the current position on demand', async () => {
    const { controller, player, sync } = makeController();
    await controller.open(makeBook(), makeEntry());
    player.emitPosition(0, 20_000); // still chapter 1, so no chapter-change save
    await controller.saveNow();
    expect(sync.saves).toHaveLength(1);
    expect(sync.saves[0]).toMatchObject({
      bookId: 'book-1',
      partFileId: 'p1',
      partOffsetMs: 20_000,
      bookPositionMs: 20_000,
      finished: false,
    });
  });
});

describe('PlayerController auto-rewind (A13)', () => {
  it('seeks back 2 s when resuming after a 2 min pause', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    player.emitPosition(0, 10_000);
    await controller.togglePlay(); // play
    expect(player.seeks).toHaveLength(0);
    await controller.togglePlay(); // pause at 10 000
    vi.advanceTimersByTime(120_000); // 2 minutes away
    await controller.togglePlay(); // resume → rewind 2 s first
    expect(player.seeks).toEqual([{ partIndex: 0, offsetMs: 8_000 }]);
    expect(player.playCalls).toBe(2);
  });

  it('uses the opened record updatedAt as the pause start on a fresh open', async () => {
    const { controller, player, sync } = makeController();
    sync.openResult = {
      kind: 'ok',
      record: makeRecord({
        bookPositionMs: 10_000,
        updatedAt: new Date(Date.now() - 120_000).toISOString(),
      }),
    };
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    expect(player.seeks).toEqual([{ partIndex: 0, offsetMs: 8_000 }]);
  });

  it('after an hour goes back to the start of a sentence', async () => {
    const { controller, player } = makeController({
      partsFor: (_, e) => ({ parts: e.parts, read: true, sentenceStart: (file: string, ms: number) => (file === e.parts[0]!.fileId && ms === 15_000 ? 11_000 : 0) }),
    });
    await controller.open(makeBook(), makeEntry());
    player.emitPosition(0, 25_000);
    await controller.togglePlay();
    await controller.togglePlay();
    vi.advanceTimersByTime(3_600_000);
    await controller.togglePlay();
    expect(player.seeks).toEqual([{ partIndex: 0, offsetMs: 11_000 }]);
  });

  it('after days starts at the beginning of the scene, and says where it was', async () => {
    const onSceneStart = vi.fn();
    const { controller, player } = makeController({ onSceneStart });
    await controller.open(makeBook(), makeEntry());
    controller.setScenes(makeBook().id, [0, 5_000, 90_000]);
    player.emitPosition(0, 45_000);
    await controller.togglePlay();
    await controller.togglePlay();
    vi.advanceTimersByTime(2 * 24 * 3_600_000);
    await controller.togglePlay();
    expect(player.seeks).toEqual([{ partIndex: 0, offsetMs: 25_000 }]);
    player.emitPosition(0, 45_000);
    await controller.togglePlay();
    vi.advanceTimersByTime(3 * 24 * 3_600_000);
    await controller.togglePlay();
    expect(player.seeks.at(-1)).toEqual({ partIndex: 0, offsetMs: 5_000 });
    expect(onSceneStart).toHaveBeenCalledExactlyOnceWith({ bookMs: 45_000, place: expect.objectContaining({ partOffsetMs: 45_000 }) });
  });
});

describe('PlayerController sleep timer', () => {
  it('pauses after a 30 min timer; extendSleep(10) adds 10 min', async () => {
    const { controller, player, state } = makeController();
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'minutes', minutes: 30 });
    expect(state().sleepRemainingMs).toBe(30 * 60_000);
    vi.advanceTimersByTime(29 * 60_000);
    expect(player.pauseCalls).toBe(0);
    controller.extendSleep(10);
    expect(state().sleepRemainingMs).toBe(11 * 60_000); // 1 min left + 10 min added
    vi.advanceTimersByTime(10 * 60_000); // t = 39 min total
    expect(player.pauseCalls).toBe(0);
    vi.advanceTimersByTime(60_000); // t = 40 min → fires
    expect(player.pauseCalls).toBe(1);
    expect(state().sleepRemainingMs).toBeNull();
  });

  it('extendSleep ends a fade at once', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
    vi.advanceTimersByTime(55_000);
    expect(player.volumes.at(-1)).toBeLessThan(1);
    controller.extendSleep(10);
    expect(player.volumes.at(-1)).toBe(1);
  });

  it('extendSleep makes the end of the chapter a timer of what is left of it and more, at the speed it plays', async () => {
    const { controller, state } = makeController();
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'endOfChapter' });
    const left = 30_000 - state().bookMs;
    controller.setSpeed(2);
    controller.extendSleep(10);
    expect(state().sleep).toMatchObject({ kind: 'minutes' });
    expect(state().sleepRemainingMs).toBe(left / 2 + 10 * 60_000);
  });

  it('a shake adds ten minutes and says so, but not without a timer', async () => {
    const onExtended = vi.fn();
    const { controller, player } = makeController({ onExtended });
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    player.handlers!.extendSleep!();
    expect(onExtended).not.toHaveBeenCalled();
    controller.setSleepTimer({ kind: 'minutes', minutes: 5 });
    player.handlers!.extendSleep!();
    expect(onExtended.mock.calls).toEqual([[15 * 60_000]]);
  });

  it('extendSleep is a no-op with no active minutes timer', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    controller.extendSleep(10);
    expect(player.pauseCalls).toBe(0);
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
    vi.advanceTimersByTime(60_000);
    expect(player.pauseCalls).toBe(1); // fired
    controller.extendSleep(10); // already fired → no-op
    vi.advanceTimersByTime(10 * 60_000);
    expect(player.pauseCalls).toBe(1);
  });

  it('an endOfChapter timer pauses at the chapter end', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'endOfChapter' });
    player.emitPosition(0, 29_000);
    expect(player.pauseCalls).toBe(0);
    player.emitPosition(0, 31_000); // crossed the 30 000 chapter boundary
    expect(player.pauseCalls).toBe(1);
  });

  it('a timer for the end of a later chapter lets the ones before it pass', async () => {
    const entry = makeEntry();
    entry.chapters = [0, 10_000, 20_000, 40_000].map((startMs, i) => ({ title: `${i + 1}`, startMs }));
    const { controller, player, state } = makeController();
    await controller.open(makeBook(), entry);
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'endOfChapter', chapter: 1 });
    player.emitPosition(0, 11_000);
    expect(player.pauseCalls).toBe(0);
    expect(state().sleep).toEqual({ kind: 'endOfChapter', chapter: 1 });
    await controller.seekBook(5_000);
    player.emitPosition(0, 19_000);
    expect(player.pauseCalls).toBe(0);
    player.emitPosition(0, 20_100);
    expect(player.pauseCalls).toBe(1);
    expect(state().sleep).toBeNull();
    // Past it, it is the end of the chapter that plays.
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'endOfChapter', chapter: 1 });
    player.emitPosition(0, 39_000);
    expect(player.pauseCalls).toBe(1);
    player.emitPosition(0, 40_100);
    expect(player.pauseCalls).toBe(2);
  });

  it('a timer of minutes ends with the sentence of a narrated ebook', async () => {
    const { controller, player } = makeController({
      partsFor: (_, e) => ({ parts: e.parts, read: true, sentenceStart: () => 25_000, nextSentence: () => 34_000 }),
    });
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
    vi.advanceTimersByTime(49_000);
    player.emitPosition(0, 20_000);
    vi.advanceTimersByTime(11_000); // it would end at 30 s, and the sentence ends 4 s later
    expect(player.pauseCalls).toBe(0);
    vi.advanceTimersByTime(4_000);
    expect(player.pauseCalls).toBe(1);
  });

  it('a timer of minutes waits for the end of the scene, as the book plays', async () => {
    const { controller, player, state } = makeController();
    await controller.open(makeBook(), makeEntry());
    controller.setScenes(makeBook().id, [0, 15_000, 50_000]);
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'minutes', minutes: 2 });
    player.emitPosition(0, 16_000);
    vi.advanceTimersByTime(59_000);
    expect(state().sleepsAtScene).toBeUndefined();
    vi.advanceTimersByTime(1_000);
    expect(state()).toMatchObject({ sleepsAtScene: true, sleepRemainingMs: 34_000 });
    vi.advanceTimersByTime(40_000); // the book doesn't go on: neither does the timer
    expect(player.pauseCalls).toBe(0);
    player.emitPosition(0, 49_000);
    vi.advanceTimersByTime(1_000);
    expect(state().sleepRemainingMs).toBe(1_000);
    player.emitPosition(0, 50_050);
    vi.advanceTimersByTime(1_000);
    expect(player.pauseCalls).toBe(1);
    expect(state()).toMatchObject({ sleep: null, sleepRemainingMs: null });
    expect(state().sleepsAtScene).toBeUndefined();
  });

  it('a timer of minutes ends by the clock where the scene goes on for long, and where nobody wants to wait', async () => {
    for (const [scenes, waitsForScene] of [[[0, 16_000 + 11 * 60_000], true], [[0, 50_000], false]] as const) {
      const { controller, player } = makeController({ waitsForScene: () => waitsForScene });
      await controller.open(makeBook(), makeEntry());
      controller.setScenes(makeBook().id, scenes);
      await controller.togglePlay();
      controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
      player.emitPosition(0, 16_000);
      vi.advanceTimersByTime(60_000);
      expect(player.pauseCalls).toBe(1);
    }
  });

  it('at bedtime a timer starts by itself while it plays, also after the last one', async () => {
    const bedtime = vi.fn((): number | null => null);
    const onSleepOff = vi.fn();
    const { controller, player, state } = makeController({ bedtime, onSleepOff });
    await controller.open(makeBook(), makeEntry());
    player.emitPosition(0, 0);
    expect(bedtime).not.toHaveBeenCalled(); // it does not play
    await controller.togglePlay();
    player.emitPosition(0, 1_000);
    expect(state().sleep).toBeNull();
    bedtime.mockReturnValue(1);
    player.emitPosition(0, 2_000);
    expect(state().sleep).toEqual({ kind: 'minutes', minutes: 1 });
    vi.advanceTimersByTime(60_000);
    expect(player.pauseCalls).toBe(1);
    player.emitPosition(0, 2_100); // the player's last word
    expect(state().sleep).toBeNull();
    await controller.togglePlay();
    vi.advanceTimersByTime(4_000);
    player.emitPosition(0, 6_000);
    expect(state().sleep).toEqual({ kind: 'minutes', minutes: 1 });
    expect(onSleepOff).not.toHaveBeenCalled();
    controller.setSleepTimer(null);
    expect(onSleepOff).toHaveBeenCalledOnce();
  });
});

describe('PlayerController "Fell asleep?" (plan 6.2)', () => {
  const ms = (p: { partOffsetMs: number | null; bookPositionMs: number }) => p.bookPositionMs;
  async function asleep() {
    const onSlept = vi.fn();
    const made = makeController({ onSlept });
    await made.controller.open(makeBook(), makeEntry());
    await made.controller.togglePlay();
    const places = () => onSlept.mock.calls.map(([n]) => [n.bookId, ms(n.set), ms(n.touched), ms(n.stopped)]);
    return { ...made, places };
  }

  it('tells where the timer was set, where the device was last touched, and where it stopped', async () => {
    const { controller, player, places } = await asleep();
    player.emitPosition(0, 1_000);
    controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
    player.emitPosition(0, 5_000);
    controller.touched();
    player.emitPosition(0, 20_000);
    vi.advanceTimersByTime(60_000);
    expect(places()).toEqual([['book-1', 1_000, 5_000, 20_000]]);
  });

  it('a seek and more time are touches, and keep where it was set', async () => {
    const { controller, player, places } = await asleep();
    controller.setSleepTimer({ kind: 'endOfChapter' });
    await controller.seekBook(4_000);
    player.emitPosition(0, 6_000);
    controller.extendSleep(10);
    player.emitPosition(0, 25_000);
    vi.advanceTimersByTime(11 * 60_000);
    expect(places()).toEqual([['book-1', 0, 6_000, 25_000]]);
  });

  it('the end of a chapter does it too, a pause or a timer that is off does not', async () => {
    const { controller, player, places } = await asleep();
    controller.setSleepTimer({ kind: 'endOfChapter' });
    controller.setSleepTimer(null);
    player.emitPosition(0, 31_000);
    controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
    await controller.togglePlay();
    vi.advanceTimersByTime(2 * 60_000);
    expect(places()).toEqual([]);
    await controller.seekBook(4_000); // less the 2 s that Play goes back after a pause
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'endOfChapter' });
    player.emitPosition(0, 31_000);
    expect(places()).toEqual([['book-1', 2_000, 2_000, 31_000]]);
  });
});

describe('PlayerController speed', () => {
  it('clamps to 0.5–3.0, rounds to 0.1, and stores it in the next save', async () => {
    const { controller, player, sync, state } = makeController();
    await controller.open(makeBook(), makeEntry()); // 'none' → rate reset to 1
    controller.setSpeed(3.7);
    expect(player.rates).toEqual([1, 3]);
    controller.setSpeed(0.2);
    expect(player.rates).toEqual([1, 3, 0.5]);
    controller.setSpeed(1.34);
    expect(player.rates).toEqual([1, 3, 0.5, 1.3]);
    expect(state().speed).toBe(1.3);
    await controller.togglePlay();
    await controller.togglePlay(); // pause → save
    expect(sync.saves).toHaveLength(1);
    expect(sync.saves[0].speed).toBe(1.3);
  });

  it('a held finger plays faster for as long as it is held, and nothing keeps that (plan 6.1)', async () => {
    const { controller, player, sync, state } = makeController();
    await controller.open(makeBook(), makeEntry());
    controller.setSpeed(1.5);
    expect(controller.hurry(2)).toBe(false); // paused
    await controller.togglePlay();
    expect(controller.hurry(2)).toBe(true);
    expect(player.rates.at(-1)).toBe(2);
    expect(state().speed).toBe(1.5);
    expect(controller.session?.speed).toBe(1.5);
    await controller.togglePlay();
    expect(sync.saves.at(-1)!.speed).toBe(1.5);
    expect(controller.hurry(null)).toBe(true);
    expect(player.rates.at(-1)).toBe(1.5);
    expect(controller.hurry(null)).toBe(false);
  });

  it('a new speed, or another book, ends it', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    controller.hurry(2);
    controller.setSpeed(1.2);
    expect(controller.hurry(null)).toBe(false);
    expect(player.rates.at(-1)).toBe(1.2);
  });
});

describe('PlayerController chapter navigation', () => {
  it('nextChapter seeks to the next chapter start', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    player.emitPosition(0, 10_000);
    await controller.nextChapter();
    expect(player.seeks).toEqual([{ partIndex: 0, offsetMs: 30_000 }]);
  });

  it('nextChapter at the last chapter seeks to the end of the book', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    player.emitPosition(0, 31_000); // chapter 1 (the last one)
    await controller.nextChapter();
    expect(player.seeks).toEqual([{ partIndex: 1, offsetMs: 60_000 }]);
  });

  it('previousChapter restarts the chapter when more than 3 s in', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    player.emitPosition(0, 40_000);
    await controller.previousChapter();
    expect(player.seeks).toEqual([{ partIndex: 0, offsetMs: 30_000 }]);
  });

  it('previousChapter jumps back when 3 s or less in', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    player.emitPosition(0, 31_000);
    await controller.previousChapter();
    expect(player.seeks).toEqual([{ partIndex: 0, offsetMs: 0 }]);
  });

  it('previousChapter at chapter 0 goes to the beginning', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    player.emitPosition(0, 1_000);
    await controller.previousChapter();
    expect(player.seeks).toEqual([{ partIndex: 0, offsetMs: 0 }]);
  });
});

describe('PlayerController sleep fade (A12)', () => {
  it('volume reads the user level, also during a fade', async () => {
    const { controller } = makeController();
    await controller.open(makeBook(), makeEntry());
    expect(controller.volume).toBe(1);
    controller.setVolume(0.8);
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
    vi.advanceTimersByTime(55_000); // half faded
    expect(controller.volume).toBe(0.8);
  });

  it('fades volume linearly over the last 10 s of a minutes timer and restores the user level', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    controller.setVolume(0.8);
    expect(player.volumes).toEqual([0.8]);
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
    vi.advanceTimersByTime(50_000); // 10 s left → the fade starts at the user level
    expect(player.volumes).toEqual([0.8, 0.8]);
    vi.advanceTimersByTime(5_000); // the fade steps down once per second
    expect(player.volumes).toEqual([0.8, 0.8, 0.72, 0.64, 0.56, 0.48, 0.4]);
    vi.advanceTimersByTime(5_000); // the timer fires and pauses, restoring the level
    expect(player.pauseCalls).toBe(1);
    expect(player.volumes).toEqual([
      0.8, 0.8, 0.72, 0.64, 0.56, 0.48, 0.4, 0.32, 0.24, 0.16, 0.08, 0.8,
    ]);
  });

  it('restores the user volume when a fading timer is extended past the fade window', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    controller.setVolume(0.5);
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
    vi.advanceTimersByTime(52_000); // the 50/51/52 s ticks land in the fade window
    expect(player.volumes).toEqual([0.5, 0.5, 0.45, 0.4]);
    controller.extendSleep(1); // back outside the 10 s window
    vi.advanceTimersByTime(1_000);
    expect(player.volumes).toEqual([0.5, 0.5, 0.45, 0.4, 0.5]);
    expect(player.pauseCalls).toBe(0);
  });

  it('follows book time for the end-of-chapter fade and restores after the pause', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    controller.setVolume(0.6);
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'endOfChapter' }); // chapter 1 ends at 30 s
    player.emitPosition(0, 25_000); // 5 s to the chapter end → mid-fade
    expect(player.volumes).toEqual([0.6, 0.3]);
    player.emitPosition(0, 31_000); // crossed the chapter end → pause + restore
    expect(player.pauseCalls).toBe(1);
    expect(player.volumes).toEqual([0.6, 0.3, 0.6]);
  });

  it('makes no volume calls when the player cannot set volume, and still pauses', async () => {
    const { controller, player } = makeController();
    player.canSetVolume = false;
    await controller.open(makeBook(), makeEntry());
    controller.setVolume(0.8); // no-op on this platform
    expect(player.volumes).toEqual([]);
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
    vi.advanceTimersByTime(60_000);
    expect(player.volumes).toEqual([]);
    expect(player.pauseCalls).toBe(1);
  });

  it('fades and restores where the volume can fade but has no slider', async () => {
    const { controller, player } = makeController();
    player.canSetVolume = false;
    player.canFade = true;
    await controller.open(makeBook(), makeEntry());
    controller.setVolume(0.5); // still no slider
    expect(controller.canSetVolume).toBe(false);
    expect(player.volumes).toEqual([]);
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
    vi.advanceTimersByTime(55_000); // the 50–55 s ticks land in the fade window
    expect(player.volumes).toEqual([1, 0.9, 0.8, 0.7, 0.6, 0.5]);
    vi.advanceTimersByTime(5_000);
    expect(player.pauseCalls).toBe(1);
    expect(player.volumes.at(-1)).toBe(1); // back to full for the next play
  });

  it('does not fade where the platform says it cannot', async () => {
    const { controller, player } = makeController();
    player.canFade = false;
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
    vi.advanceTimersByTime(60_000);
    expect(player.volumes).toEqual([]);
    expect(player.pauseCalls).toBe(1);
  });

  it('clamps setVolume to the 0–1 range', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    controller.setVolume(1.5);
    controller.setVolume(-0.2);
    expect(player.volumes).toEqual([1, 0]);
  });
});
describe('PlayerController media session (plan 1.1 Task 7, #11)', () => {
  function entryWithAuthor(): IndexEntry {
    return { ...makeEntry(), meta: { title: 'Test Book', author: 'A. Writer' } };
  }

  it('publishes chapter / author / book / artwork on open and on every chapter change', async () => {
    const { controller, player } = makeController({ artworkFor: async () => 'blob:cover-1' });
    await controller.open(makeBook(), entryWithAuthor());
    // Text goes up at once; the artwork follows when the cover resolves.
    await vi.waitFor(() => expect(player.metadata.at(-1)?.artworkUrl).toBe('blob:cover-1'));
    expect(player.metadata.at(-1)).toEqual({
      title: 'Chapter 1',
      artist: 'A. Writer',
      album: 'Test Book',
      artworkUrl: 'blob:cover-1',
    });
    const n = player.metadata.length;
    player.emitPosition(0, 31_000); // into chapter 2
    expect(player.metadata).toHaveLength(n + 1);
    expect(player.metadata.at(-1)).toMatchObject({ title: 'Chapter 2', album: 'Test Book', artworkUrl: 'blob:cover-1' });
    player.emitPosition(0, 32_000); // same chapter: nothing new
    expect(player.metadata).toHaveLength(n + 1);
  });

  it('resuming into a later chapter shows that chapter on the lock screen', async () => {
    const { controller, player, sync } = makeController();
    sync.openResult = { kind: 'ok', record: makeRecord({ bookPositionMs: 45_000, partOffsetMs: 45_000 }) };
    await controller.open(makeBook(), entryWithAuthor());
    expect(player.metadata.at(-1)).toMatchObject({ title: 'Chapter 2' });
  });

  it('media session handlers map to controller actions', async () => {
    const { controller, player, settings } = makeController();
    settings.skipBackMs = 15_000;
    settings.skipForwardMs = 30_000;
    const h = player.handlers!;
    expect(h).not.toBeNull();
    await controller.open(makeBook(), makeEntry());
    player.emitPosition(1, 10_000); // book 70 s

    h.play();
    await vi.waitFor(() => expect(player.playCalls).toBe(1));
    h.pause();
    expect(player.pauseCalls).toBe(1);

    const last = () => player.seeks.at(-1);
    h.seekBackward();
    await vi.waitFor(() => expect(last()).toEqual({ partIndex: 0, offsetMs: 55_000 }));
    h.seekForward();
    await vi.waitFor(() => expect(last()).toEqual({ partIndex: 1, offsetMs: 25_000 }));
    h.previousTrack(); // skip back, per screens.html §6
    await vi.waitFor(() => expect(last()).toEqual({ partIndex: 1, offsetMs: 10_000 }));
    h.nextTrack(); // skip forward
    await vi.waitFor(() => expect(last()).toEqual({ partIndex: 1, offsetMs: 40_000 }));
    h.seekTo(5_000); // part-relative: 5 s into the current part (part 2)
    await vi.waitFor(() => expect(last()).toEqual({ partIndex: 1, offsetMs: 5_000 }));
    expect(controller.state).toBeDefined();
  });

  it('external pause event triggers save and stops ticker', async () => {
    const { controller, player, sync } = makeController();
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    player.emitPosition(0, 12_000);
    const before = sync.saves.length;
    player.setState('paused'); // what WebPlayer now reports for a lock-screen pause
    expect(sync.saves.length).toBe(before + 1);
    expect(sync.saves.at(-1)).toMatchObject({ bookPositionMs: 12_000 });
    vi.advanceTimersByTime(60_000);
    expect(sync.saves.length).toBe(before + 1); // ticker stopped
  });

  it('an error saves the last good position', async () => {
    const { controller, player, sync } = makeController();
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    player.emitPosition(0, 47_000);
    const before = sync.saves.length;
    player.setState('error'); // plan 1.2 Task 6 (m17)
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(sync.saves.length).toBe(before + 1);
    expect(sync.saves.at(-1)).toMatchObject({ bookPositionMs: 47_000 });
  });
});

describe('PlayerController.updateDetails (plan 1.6 Task 3)', () => {
  /** The same book as it shows after an edit. */
  function edited(over: Partial<IndexEntry> = {}): IndexEntry {
    return {
      ...makeEntry(),
      meta: { title: 'New Title', author: 'New Author' },
      chapters: [
        { title: 'Opening', startMs: 0 },
        { title: 'Ending', startMs: 30_000 },
      ],
      ...over,
    };
  }
  const calls = (p: FakePlayer) => [p.loads.length, p.seeks.length, p.playCalls, p.pauseCalls, p.rates.length];

  it('while playing: new names and artwork on the lock screen, and nothing else', async () => {
    let cover = 'blob:old';
    const { controller, player, sync, state } = makeController({ artworkFor: async () => cover });
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    player.emitPosition(0, 31_000);
    await vi.waitFor(() => expect(player.metadata.at(-1)?.artworkUrl).toBe('blob:old'));
    const before = { calls: calls(player), saves: sync.saves.length, state: state() };

    cover = 'blob:new';
    await controller.updateDetails({ ...makeBook(), title: 'New Title' }, edited());
    expect(player.metadata.at(-1)).toEqual({ title: 'Ending', artist: 'New Author', album: 'New Title', artworkUrl: 'blob:new' });
    expect({ calls: calls(player), saves: sync.saves.length, state: state() }).toEqual(before);

    // The next chapter has its new name too, and what is saved is the same as ever.
    await controller.seekBook(1_000);
    expect(player.metadata.at(-1)).toMatchObject({ title: 'Opening' });
    await controller.saveNow();
    expect(sync.saves.at(-1)).toMatchObject({ bookPositionMs: 1_000, partFileId: 'p1', partOffsetMs: 1_000 });
  });

  it('never takes over other times, even with as many chapters', async () => {
    const { controller, player, state } = makeController();
    await controller.open(makeBook(), makeEntry());
    await controller.updateDetails(
      makeBook(),
      edited({ parts: [{ fileId: 'p1', durationMs: 5 }], chapters: [{ title: 'Opening', startMs: 0 }, { title: 'Ending', startMs: 3 }] }),
    );
    expect(state()).toMatchObject({ totalMs: 120_000, chapterIndex: 0 });
    await controller.nextChapter();
    expect(player.seeks.at(-1)).toEqual({ partIndex: 0, offsetMs: 30_000 });
    await controller.previousChapter();
    expect(player.seeks.at(-1)).toEqual({ partIndex: 0, offsetMs: 0 });
  });

  it('ignores another book, another chapter count, and no open book', async () => {
    const { controller, player } = makeController({ artworkFor: async () => 'blob:x' });
    await controller.updateDetails(makeBook(), edited());
    expect(player.metadata).toEqual([]);
    await controller.open(makeBook(), makeEntry());
    await vi.waitFor(() => expect(player.metadata.at(-1)?.artworkUrl).toBe('blob:x'));
    const before = player.metadata.length;
    await controller.updateDetails({ ...makeBook(), id: 'book-2' }, edited({ bookId: 'book-2' }));
    await controller.updateDetails(makeBook(), edited({ chapters: [{ title: 'Only', startMs: 0 }] }));
    expect(player.metadata).toHaveLength(before);
  });

  it('artwork: a slow older answer loses, and none at all clears it', async () => {
    const answers: Array<(url: string | null) => void> = [];
    const { controller, player } = makeController({ artworkFor: () => new Promise((r) => answers.push(r)) });
    await controller.open(makeBook(), makeEntry());
    const second = controller.updateDetails(makeBook(), edited());
    answers[1]('blob:second');
    await second;
    answers[0]('blob:first');
    await vi.advanceTimersByTimeAsync(0);
    expect(player.metadata.at(-1)?.artworkUrl).toBe('blob:second');

    const third = controller.updateDetails(makeBook(), edited());
    answers[2](null);
    await third;
    expect(player.metadata.at(-1)).not.toHaveProperty('artworkUrl');
  });

  it('reaches a book whose open still waits for the previous book to be saved', async () => {
    const { controller, player, sync } = makeController();
    await controller.open({ ...makeBook(), id: 'book-0' }, { ...makeEntry(), bookId: 'book-0' });
    player.emitPosition(0, 5_000);
    let saved!: () => void;
    vi.spyOn(sync, 'save').mockImplementationOnce(() => new Promise<void>((r) => (saved = r)));
    const opening = controller.open(makeBook(), makeEntry());
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.currentBookId).toBe('book-0');

    await controller.updateDetails({ ...makeBook(), title: 'New Title' }, edited());
    expect(player.metadata.at(-1)).toMatchObject({ album: 'Test Book' }); // still the previous one
    saved();
    await opening;
    expect(player.metadata.at(-1)).toMatchObject({ title: 'Opening', artist: 'New Author', album: 'New Title' });
  });

  it('reaches a book whose position is still being looked up', async () => {
    const { controller, player, sync } = makeController();
    let found!: (r: OpenResult) => void;
    vi.spyOn(sync, 'open').mockImplementationOnce(() => new Promise<OpenResult>((r) => (found = r)));
    const opening = controller.open(makeBook(), makeEntry());
    await vi.advanceTimersByTimeAsync(0);
    await controller.updateDetails(makeBook(), edited());
    found({ kind: 'ok', record: makeRecord({ bookPositionMs: 45_000 }) });
    await opening;
    expect(player.loads).toHaveLength(1);
    expect(player.metadata.at(-1)).toMatchObject({ title: 'Ending', album: 'New Title' });
  });
});

describe('PlayerController open decision (plan 1.2 Task 2)', () => {
  const conflictResult = (): OpenResult => ({
    kind: 'conflict',
    record: makeRecord({ bookPositionMs: 10_000 }),
    entries: [
      { bookPositionMs: 10_000, partFileId: 'p1', partOffsetMs: 10_000, deviceId: 'd1', deviceName: 'iPad', listenedAt: new Date().toISOString() },
      { bookPositionMs: 90_000, partFileId: 'p2', partOffsetMs: 30_000, deviceId: 'd2', deviceName: 'Phone', listenedAt: new Date().toISOString() },
    ],
  });

  it('open pauses the previous book', async () => {
    const { controller, player, state } = makeController();
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    expect(state().playing).toBe(true);
    const pausesBefore = player.pauseCalls;
    await controller.open({ ...makeBook(), id: 'book-2' }, { ...makeEntry(), bookId: 'book-2' });
    expect(player.pauseCalls).toBeGreaterThan(pausesBefore);
    expect(state().playing).toBe(false);
  });

  it('open raises the decision itself, and choose clears it and opens the gate', async () => {
    const { controller, player, sync, state } = makeController(ASK);
    sync.openResult = conflictResult();
    let decision: unknown = 'unset';
    controller.decision.subscribe((d) => (decision = d));
    await controller.open(makeBook(), makeEntry());
    expect(decision).toMatchObject({ kind: 'conflict' });
    expect(state().awaitingDecision).toBe(true);
    await controller.choose({ bookPositionMs: 90_000, speed: 1.3 });
    expect(decision).toBeNull();
    expect(state().awaitingDecision).toBe(false);
    expect(state().bookMs).toBe(90_000);
    expect(player.loads.at(-1)).toMatchObject({ partIndex: 1, offsetMs: 30_000 });
  });

  it('requestDecision ignores a result for a book that is not open', async () => {
    const { controller, state } = makeController();
    await controller.open(makeBook(), makeEntry());
    let decision: unknown = 'unset';
    controller.decision.subscribe((d) => (decision = d));
    const other = conflictResult();
    if (other.kind === 'conflict') other.record = makeRecord({ bookId: 'someone-else' });
    controller.requestDecision(other as Extract<OpenResult, { kind: 'conflict' }>);
    expect(decision).toBeNull();
    expect(state().awaitingDecision).toBe(false);
  });

  it('media session handlers do nothing while awaiting a decision', async () => {
    const { controller, player, sync } = makeController(ASK);
    sync.openResult = conflictResult();
    await controller.open(makeBook(), makeEntry());
    const h = player.handlers!;
    h.play();
    h.seekForward();
    h.seekBackward();
    h.nextTrack();
    h.previousTrack();
    h.seekTo(5_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(player.playCalls).toBe(0);
    expect(player.seeks).toHaveLength(0);
    expect(player.loads).toHaveLength(0);
  });

  it('bookmark jump keeps playing and does not bypass the gate', async () => {
    const { controller, player, sync, state } = makeController(ASK);
    await controller.open(makeBook(), makeEntry());
    await controller.togglePlay();
    const loads = player.loads.length;
    await controller.seekBook(70_000); // the bookmark jump
    expect(player.loads).toHaveLength(loads); // a seek, not a reload
    expect(state().playing).toBe(true);
    expect(state().bookMs).toBe(70_000);

    // While a decision is pending, a jump changes nothing.
    sync.openResult = conflictResult();
    await controller.open({ ...makeBook(), id: 'book-2' }, { ...makeEntry(), bookId: 'book-2' });
    const seeks = player.seeks.length;
    await controller.seekBook(20_000);
    expect(player.seeks).toHaveLength(seeks);
    expect(state().awaitingDecision).toBe(true);
  });
});

describe('PlayerController visualizer passthrough (plan 1.3 Task 4)', () => {
  it('readFrequency returns 0 when the platform has none', async () => {
    const { controller } = makeController();
    await controller.open(makeBook(), makeEntry());
    // FakePlayer has no readFrequency method.
    expect(controller.readFrequency(new Uint8Array(16))).toBe(0);
  });

  it('setVisualizer and readFrequency pass through when the platform has them', async () => {
    const { controller, player } = makeController();
    await controller.open(makeBook(), makeEntry());
    const visualizerCalls: boolean[] = [];
    (player as unknown as Record<string, unknown>)['setVisualizer'] = (on: boolean) => {
      visualizerCalls.push(on);
    };
    (player as unknown as Record<string, unknown>)['readFrequency'] = (into: Uint8Array) => {
      into.fill(7);
      return 44_100;
    };
    controller.setVisualizer(true);
    expect(visualizerCalls).toEqual([true]);
    const buf = new Uint8Array(4);
    expect(controller.readFrequency(buf)).toBe(44_100);
    expect(Array.from(buf)).toEqual([7, 7, 7, 7]);
  });
});

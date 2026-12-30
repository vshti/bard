/**
 * Plan 3.1 Task 4: the controller lets go of the open book when Bard leaves the
 * screen, and takes hold of what the native part made of it. The engine is real.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { NativeReturn } from '../../../src/platform/capacitor/bridge';
import type { Book } from '../../../src/core/types';
import { PlaceNotSavedError } from '../../../src/core/player/controller';
import type { ProgressRecord } from '../../../src/core/sync/records';
import { BOOK, Drive, Kv, MIN, PROGRESS, START, THREE, at, device, real, savedAt, settle } from './placeDevices';

type Live = NonNullable<NativeReturn['live']>;
const iso = (min: number) => new Date(START + min * MIN).toISOString();
const TITLED = { id: BOOK, title: BOOK } as Book;
const live = (over: Partial<Live> = {}): Live => ({
  fileIds: THREE,
  partIndex: 1,
  offsetMs: 20 * MIN,
  playing: false,
  speed: 1,
  finished: false,
  sleep: null,
  pausedAtMs: START + 60 * MIN,
  lookedAtMs: null,
  ...over,
});
const heard = (partFileId: string, min: number, atMin: number, over = {}): Pick<NativeReturn, 'bookId' | 'known' | 'kept'> => ({
  bookId: BOOK,
  known: null,
  kept: {
    partFileId,
    partOffsetMs: min * MIN,
    bookPositionMs: (THREE.indexOf(partFileId) * 60 + min) * MIN,
    speed: 1,
    finished: false,
    listenedAt: iso(atMin),
    base: 'v1',
    ...over,
  },
});

let drive: Drive;
beforeEach(() => {
  vi.useFakeTimers();
  drive = new Drive();
});
afterEach(() => vi.useRealTimers());

/** Paused at f1@10, in Drive as v1. */
async function phone(opts: Parameters<typeof device>[2] = {}) {
  at(0);
  const d = device(drive, 'phone', opts);
  await d.open(real(THREE));
  await d.hear(0, 10);
  expect(savedAt(drive.record())).toBe('f1@10');
  const calls: string[] = [];
  for (const name of ['load', 'play', 'pause', 'seek'] as const) {
    const real = (d.player[name] as (...a: unknown[]) => unknown).bind(d.player);
    (d.player as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => (calls.push(name), real(...a));
  }
  return { ...d, calls };
}
type Phone = Awaited<ReturnType<typeof phone>>;
/** The same phone after its web code was started anew. */
const restarted = (kv: Kv) => device(drive, 'phone', { kv });

const saves = (d: Phone) => vi.spyOn(d.sync, 'save');

test('a timer that was set natively brings where it was set', async () => {
  const d = await phone();
  await d.controller.detach();
  const awake = { set: { fileId: 'f1', offsetMs: 3 * MIN }, touched: { fileId: 'f1', offsetMs: 5 * MIN } };
  const sleep = { kind: 'minutes' as const, endsAtMs: Date.now() + 10 * MIN };
  const rest = await d.controller.attach(TITLED, real(THREE), live({ playing: true, sleep, awake }));
  await rest?.();
  expect(d.controller.session?.awake?.set).toMatchObject({ partFileId: 'f1', partOffsetMs: 3 * MIN });
});

describe('detach', () => {
  test('stores the last place first, then nothing more, whatever the player says for 10 minutes', async () => {
    const d = await phone();
    await d.controller.togglePlay();
    d.player.hear(0, 12);
    await d.controller.detach();
    expect(savedAt(d.local())).toBe('f1@12');

    const saved = saves(d);
    for (let min = 13; min < 23; min++) {
      d.player.hear(min < 18 ? 0 : 1, min); // into another chapter too
      await vi.advanceTimersByTimeAsync(MIN);
    }
    d.player.emit('paused');
    d.player.emit('ended');
    await vi.advanceTimersByTimeAsync(MIN);
    expect(saved).not.toHaveBeenCalled();
    expect(d.state()).toMatchObject({ bookMs: 12 * MIN });
    expect(d.local().finished).toBe(false);
  });

  test('saving, moving in the book and looking in Drive do nothing; the player gets no command', async () => {
    const d = await phone();
    await d.controller.detach();
    const saved = saves(d);
    const looked = vi.spyOn(d.sync, 'open');
    d.calls.length = 0;
    await d.controller.saveNow();
    await d.controller.saveIfChanged();
    await d.controller.skip(30_000);
    await d.controller.seekBook(50 * MIN);
    await d.controller.nextChapter();
    await d.controller.recheck();
    void d.controller.togglePlay();
    d.player.handlers.play();
    d.player.handlers.nextTrack();
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(saved).not.toHaveBeenCalled();
    expect(looked).not.toHaveBeenCalled();
    expect(d.calls).toEqual([]);
  });

  test('a sleep timer no longer pauses or fades', async () => {
    const d = await phone();
    await d.controller.togglePlay();
    d.controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
    await d.controller.detach();
    d.calls.length = 0;
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(d.calls).toEqual([]);
  });

  test('a look under way stops: what it finds later moves nothing', async () => {
    const d = await phone();
    at(70);
    let answer!: () => void;
    const slow = new Promise<void>((resolve) => (answer = resolve));
    const get = drive.get;
    drive.get = async (n) => (await slow, get(n));
    const theirs: ProgressRecord = { ...drive.record(), partFileId: 'f3', partOffsetMs: 30 * MIN, bookPositionMs: 150 * MIN, listenedAt: iso(50), updatedAt: iso(50), deviceId: 'ipad', deviceName: 'ipad' };
    drive.files.set(PROGRESS, { text: JSON.stringify(theirs), version: 'theirs' });
    void d.controller.recheck();
    await settle();
    await d.controller.detach();
    d.calls.length = 0;
    answer();
    await vi.advanceTimersByTimeAsync(MIN);
    expect(d.calls).toEqual([]);
  });

  test('works without a book, and twice', async () => {
    const d = device(drive, 'phone');
    await d.controller.detach();
    await d.controller.detach();
    d.controller.resume();
    await d.open(real(THREE));
    expect(d.state().awaitingDecision).toBe(false);
  });

  test('a save that fails does not keep it from letting go', async () => {
    const d = await phone();
    await d.controller.togglePlay();
    d.player.hear(0, 12);
    vi.spyOn(d.sync, 'save').mockRejectedValue(new Error('disk full'));
    await d.controller.detach();
    d.player.hear(0, 13);
    expect(d.state().bookMs).toBe(12 * MIN);
  });
});

describe('attach', () => {
  /** What the native part heard is stored, and the controller takes hold. */
  async function back(d: Pick<Phone, 'sync' | 'controller'>, place: ReturnType<typeof heard> | null, l: Live | null) {
    d.controller.listen();
    if (place) await d.sync.takeBack(place);
    await (await d.controller.attach(TITLED, real(THREE), l))?.();
    await settle();
  }

  test('while playing: no interruption; place, speed, sleep timer are there and the gate is open', async () => {
    const d = await phone();
    await d.controller.togglePlay();
    await d.controller.detach();
    at(61);
    d.player.part = 1;
    d.player.ms = 20 * MIN;
    d.calls.length = 0;
    const endsAtMs = START + 66 * MIN;
    await back(d, heard('f2', 20, 60.9), live({ playing: true, speed: 1.5, offsetMs: 20 * MIN + 3_000, sleep: { kind: 'minutes', endsAtMs }, pausedAtMs: null }));

    expect(d.calls).toEqual([]);
    expect(d.state()).toMatchObject({ bookId: BOOK, bookMs: 80 * MIN + 3_000, chapterIndex: 1, playing: true, speed: 1.5, sleepRemainingMs: 5 * MIN, awaitingDecision: false });
    // What is heard right now is stored before the native part may drop its copy.
    expect(d.local()).toMatchObject({ partFileId: 'f2', partOffsetMs: 20 * MIN + 3_000, speed: 1.5 });
    d.player.hear(1, 21);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(savedAt(d.local())).toBe('f2@21');
    // The timer still ends the playing.
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(d.calls).toEqual(['pause']);
    expect(d.state().playing).toBe(false);
  });

  test('an end-of-chapter timer goes on for the chapter it is in now', async () => {
    const d = await phone();
    await d.controller.detach();
    d.player.emit('playing');
    d.calls.length = 0;
    await back(d, heard('f2', 20, 60), live({ playing: true, sleep: { kind: 'endOfChapter' }, pausedAtMs: null }));
    d.player.hear(1, 59);
    expect(d.calls).toEqual([]);
    d.player.hear(2, 0);
    expect(d.calls).toEqual(['pause']);
  });

  test('paused: nothing is loaded, and nothing counts as heard just now', async () => {
    const d = await phone();
    await d.controller.detach();
    at(200);
    d.calls.length = 0;
    // The player stands a moment from what was stored.
    await back(d, heard('f2', 20, 60), live({ offsetMs: 20 * MIN + 400 }));
    await d.controller.saveIfChanged();
    await settle();
    expect(d.calls).toEqual([]);
    expect(d.state()).toMatchObject({ bookMs: 80 * MIN, playing: false });
    expect(d.local()).toMatchObject({ partFileId: 'f2', listenedAt: iso(60) });
  });

  test('paused for over an hour, there and here: Play goes back 10 s, and looks in Drive first', async () => {
    const d = await phone();
    await d.controller.detach();
    at(121);
    await back(d, heard('f2', 20, 60), live());
    const looked = vi.spyOn(d.sync, 'open');
    await d.controller.togglePlay();
    expect(looked).toHaveBeenCalledTimes(1);
    expect(d.player.part * 60 * MIN + d.player.ms).toBe(80 * MIN - 10_000);
  });

  test('the native part looked just now: Play does not look again', async () => {
    const d = await phone();
    await d.controller.detach();
    at(121);
    await back(d, heard('f2', 20, 60), live({ lookedAtMs: START + 121 * MIN - 5_000 }));
    const looked = vi.spyOn(d.sync, 'open');
    await d.controller.togglePlay();
    expect(looked).not.toHaveBeenCalled();
  });

  test('a sleep timer that ran out natively is gone', async () => {
    const d = await phone();
    await d.controller.togglePlay();
    d.controller.setSleepTimer({ kind: 'minutes', minutes: 30 });
    await d.controller.detach();
    await back(d, heard('f2', 20, 30), live());
    expect(d.state()).toMatchObject({ sleep: null, sleepRemainingMs: null, playing: false });
  });

  test('a book finished natively stays finished, at its end', async () => {
    const d = await phone();
    await d.controller.detach();
    await back(d, heard('f3', 60, 60, { finished: true }), live({ partIndex: 2, offsetMs: 60 * MIN, finished: true }));
    await d.controller.saveIfChanged();
    await d.controller.recheck();
    await settle();
    expect(d.state()).toMatchObject({ bookMs: 180 * MIN, playing: false });
    expect(d.local()).toMatchObject({ partFileId: 'f3', finished: true });
  });

  test('cold start: takes hold of a book the web code never opened', async () => {
    const { kv, controller } = await phone();
    await controller.detach();
    const d = restarted(kv);
    d.player.sources = THREE.map((fileId) => ({ fileId, url: fileId }));
    d.player.emit('playing');
    await d.controller.detach();
    const loaded = vi.spyOn(d.player, 'load');
    await back(d, heard('f2', 20, 60), live({ playing: true, pausedAtMs: null }));
    expect(loaded).not.toHaveBeenCalled();
    expect(d.state()).toMatchObject({ bookId: BOOK, bookMs: 80 * MIN, playing: true, awaitingDecision: false });
    d.player.hear(1, 25);
    d.player.pause();
    await settle();
    expect(savedAt(d.local())).toBe('f2@25');
  });

  describe('the player has other files than the entry', () => {
    const FOUR = ['f1', 'f2', 'new', 'f3'];
    const inThird = { ...live({ playing: true, pausedAtMs: null }), fileIds: FOUR, partIndex: 3 };

    test('the folder is read again; when it has them, the sound goes on', async () => {
      const { kv, controller } = await phone();
      await controller.detach();
      const d = restarted(kv);
      d.player.emit('playing');
      await d.controller.detach();
      d.folder.now = real(FOUR);
      const loaded = vi.spyOn(d.player, 'load');
      await back(d, heard('f3', 20, 60), inThird);
      expect(d.folder.looks).toBe(1);
      expect(loaded).not.toHaveBeenCalled();
      d.player.hear(3, 21);
      d.player.pause();
      await settle();
      expect(savedAt(d.local())).toBe('f3@21');
    });

    test('when it does not, the book is loaded at its own file, and plays on', async () => {
      const { kv, controller } = await phone();
      await controller.detach();
      const d = restarted(kv);
      d.player.emit('playing');
      await d.controller.detach();
      d.folder.now = real(THREE);
      await back(d, heard('f3', 20, 60), inThird);
      expect(d.player.where()).toBe('f3@20');
      expect([d.player.state, d.state().playing]).toEqual(['playing', true]);
      expect(savedAt(d.local())).toBe('f3@20');
    });
  });

  test('the book on screen keeps its files, though the library has others by now', async () => {
    const d = await phone();
    await d.controller.togglePlay();
    await d.controller.detach();
    d.calls.length = 0;
    await d.sync.takeBack(heard('f2', 20, 60));
    await (await d.controller.attach(TITLED, real(['f0', ...THREE]), live({ playing: true, pausedAtMs: null })))?.();
    expect([d.calls, d.folder.looks]).toEqual([[], 0]);
    d.player.hear(1, 21);
    d.player.pause();
    await settle();
    expect(savedAt(d.local())).toBe('f2@21');
  });

  test('nothing is loaded natively any more: opens as usual, at what came back', async () => {
    const d = await phone();
    await d.controller.detach();
    d.calls.length = 0;
    await back(d, heard('f2', 20, 60), null);
    expect(d.calls).toContain('load');
    expect(d.player.where()).toBe('f2@20');
    expect(d.state()).toMatchObject({ bookMs: 80 * MIN, awaitingDecision: false });
  });

  test('paused somewhere else than what is stored: the stored place counts', async () => {
    const d = await phone();
    await d.controller.detach();
    await back(d, heard('f2', 20, 60), live({ partIndex: 0, offsetMs: 0 }));
    expect([d.player.where(), savedAt(d.local())]).toEqual(['f2@20', 'f2@20']);
  });

  test('what the player says between the answer and taking hold counts, what came before does not', async () => {
    const d = await phone();
    await d.controller.togglePlay();
    await d.controller.detach();
    d.player.hear(0, 40); // was on its way already
    d.controller.listen();
    await d.sync.takeBack(heard('f2', 20, 60));
    d.player.hear(1, 22);
    d.player.emit('paused'); // headphones unplugged
    await d.controller.attach(TITLED, real(THREE), live({ playing: true, pausedAtMs: null }));
    await settle();
    expect(d.state()).toMatchObject({ playing: false, bookMs: 82 * MIN });
    expect(savedAt(d.local())).toBe('f2@22');
  });

  test('a tap on Play meanwhile shows, and counts once the place is back; a second one takes it back', async () => {
    for (const taps of [1, 2]) {
      const d = await phone();
      await d.controller.detach();
      d.calls.length = 0;
      for (let i = 0; i < taps; i++) void d.controller.togglePlay();
      expect(d.state()).toMatchObject({ playing: taps === 1, awaitingDecision: false });
      expect(d.calls).toEqual([]);
      await back(d, heard('f2', 20, 0.5), live({ pausedAtMs: START + 0.5 * MIN }));
      expect(d.calls).toEqual(taps === 1 ? ['play'] : []);
      expect(d.state().playing).toBe(taps === 1);
      drive = new Drive();
    }
  });

  test('a tap on Pause meanwhile pauses, and leaving again forgets a tap', async () => {
    const d = await phone();
    await d.controller.togglePlay();
    await d.controller.detach();
    void d.controller.togglePlay();
    await back(d, heard('f2', 20, 60), live({ playing: true, pausedAtMs: null }));
    expect(d.state().playing).toBe(false);

    await d.controller.detach();
    void d.controller.togglePlay();
    await d.controller.detach(); // off screen again, before the place was back
    d.calls.length = 0;
    await back(d, null, live({ pausedAtMs: START }));
    expect(d.calls).toEqual([]);
  });

  test('speed and sleep timer chosen meanwhile win over the native ones', async () => {
    const d = await phone();
    await d.controller.detach();
    d.controller.setSpeed(2);
    d.controller.setSleepTimer({ kind: 'endOfChapter' });
    await back(d, heard('f2', 20, 60), live({ speed: 1 }));
    expect(d.state()).toMatchObject({ speed: 2, sleep: { kind: 'endOfChapter' } });
  });

  test('a finished mark set meanwhile goes on what came back', async () => {
    const d = await phone();
    await d.controller.detach();
    const marked = d.controller.markFinished(true);
    await back(d, heard('f2', 20, 60), live());
    await marked;
    expect(d.local()).toMatchObject({ partFileId: 'f2', finished: true });
  });

  describe('a question is on screen', () => {
    async function asked(follow = false) {
      const d = await phone({ follow });
      const theirs: ProgressRecord = { ...drive.record(), partFileId: 'f3', partOffsetMs: 30 * MIN, bookPositionMs: 150 * MIN, listenedAt: iso(50), updatedAt: iso(50), deviceId: 'ipad', deviceName: 'ipad' };
      drive.files.set(PROGRESS, { text: JSON.stringify(theirs), version: 'theirs' });
      at(51);
      await d.controller.recheck();
      expect(d.asked()?.kind).toBe('other-device');
      d.sync.setUploadGate(async () => false);
      await d.controller.detach();
      return d;
    }

    test('nothing was heard: it stays, and an answer given meanwhile counts', async () => {
      const d = await asked();
      const question = d.asked()!;
      const answer = d.answer((question as { remote: ProgressRecord }).remote);
      await settle();
      expect(d.asked()).toBe(question);
      await back(d, null, live({ partIndex: 0, offsetMs: 10 * MIN, pausedAtMs: START }));
      await answer;
      expect([d.asked(), d.player.where()]).toEqual([null, 'f3@30']);
    });

    test('something was heard: it comes again, with that place in it', async () => {
      const d = await asked();
      const answer = d.answer((d.asked() as { local: ProgressRecord }).local);
      await back(d, heard('f2', 20, 60), live());
      await answer;
      await d.controller.recheck();
      await settle();
      expect(d.state().awaitingDecision).toBe(true);
      expect(JSON.stringify(d.asked())).toContain('"partFileId":"f2"');
    });

    test('it plays: the sound goes on, and the next pause asks', async () => {
      const d = await asked();
      d.player.emit('playing');
      d.calls.length = 0;
      await back(d, heard('f2', 20, 60), live({ playing: true, pausedAtMs: null }));
      expect([d.calls, d.asked()]).toEqual([[], null]);
      d.player.hear(1, 25);
      d.player.pause();
      await settle();
      expect(JSON.stringify(d.asked())).toContain('"partFileId":"f2"');
    });
  });

  test('Undo of a move made natively works at the first tap', async () => {
    const d = await phone();
    await d.controller.detach();
    await back(d, heard('f2', 20, 60), live());
    const previous = { ...heard('f1', 40, 55).kept!, deviceId: 'phone', deviceName: 'phone' };
    d.controller.showMove({ bookId: BOOK, toMs: 80 * MIN, deviceName: 'ipad', previous });
    await d.controller.undoMove();
    await settle();
    expect([d.player.where(), savedAt(d.local()), d.moved()]).toEqual(['f1@40', 'f1@40', null]);
  });
});

describe('another part of Bard has taken the place over without a word', () => {
  async function overtaken(follow = true) {
    const owner = { web: true };
    return { ...(await phone({ follow, owns: () => owner.web })), owner };
  }

  test('a save that fires late stores nothing, and the controller lets go', async () => {
    const d = await overtaken();
    await d.controller.togglePlay();
    d.player.hear(0, 12);
    d.owner.web = false;
    const saved = saves(d);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(saved).not.toHaveBeenCalled();
    d.player.hear(0, 14);
    expect(d.state().bookMs).toBe(12 * MIN);
  });

  test('a look that starts late asks nobody and moves nothing', async () => {
    const d = await overtaken();
    d.owner.web = false;
    const looked = vi.spyOn(d.sync, 'open');
    d.calls.length = 0;
    await d.controller.recheck();
    expect(looked).not.toHaveBeenCalled();
    expect(d.calls).toEqual([]);
  });

  test('a look that ends late moves nothing', async () => {
    const d = await overtaken();
    const theirs: ProgressRecord = { ...drive.record(), partFileId: 'f3', partOffsetMs: 30 * MIN, bookPositionMs: 150 * MIN, listenedAt: iso(50), updatedAt: iso(50), deviceId: 'ipad', deviceName: 'ipad' };
    drive.files.set(PROGRESS, { text: JSON.stringify(theirs), version: 'theirs' });
    const open = d.sync.open.bind(d.sync);
    vi.spyOn(d.sync, 'open').mockImplementation(async (id) => {
      const result = await open(id);
      d.owner.web = false;
      return result;
    });
    d.calls.length = 0;
    await d.controller.recheck();
    await settle();
    expect(d.calls).toEqual([]);
  });

  test('a sleep timer that is due late does not pause', async () => {
    const d = await overtaken();
    await d.controller.togglePlay();
    d.controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
    d.owner.web = false;
    d.calls.length = 0;
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(d.calls).toEqual([]);
  });

  test('a save goes in at the time its place was heard, not at the time it was written', async () => {
    const d = await overtaken();
    await d.controller.togglePlay();
    at(5);
    d.player.hear(0, 12);
    at(90); // frozen for a while
    await d.controller.saveNow();
    expect(d.local()).toMatchObject({ partFileId: 'f1', partOffsetMs: 12 * MIN, listenedAt: iso(5) });
  });
});

/**
 * Re-review N4: native has given the place back and saves no more, while the page still looks up the book's files.
 * Storage refuses what was heard since, when a book is tapped.
 */
describe('a book is tapped while the book that plays is still looked up', () => {
  const B = { id: 'book-2', title: 'Two' } as Book;
  const FOUR = ['f1', 'f2', 'new', 'f3'];
  const place = (kv: Kv, id = BOOK) => {
    const record = kv.map.get(`progress/${id}`) as ProgressRecord | undefined;
    return record && savedAt(record);
  };

  /** f3@20 is stored, as heard at 11:00, and f3@25 was heard at 11:05. `found` ends the look for the files. */
  async function loose() {
    const { kv, controller } = await phone();
    await controller.detach();
    let found!: () => void;
    const looked = new Promise<void>((resolve) => (found = resolve));
    const d = device(drive, 'phone', { kv, owns: () => true, lookAgain: async () => (await looked, real(FOUR)) });
    d.player.emit('playing');
    await d.controller.detach();
    at(60);
    d.controller.listen();
    await d.sync.takeBack(heard('f3', 20, 60));
    const rest = await d.controller.attach(TITLED, { ...real(THREE), meta: { title: 'One' } }, { ...live({ playing: true, pausedAtMs: null }), fileIds: FOUR, partIndex: 3 });
    const attached = rest!();
    at(65);
    d.player.hear(3, 25);
    const { set } = kv;
    const storage = { refuses: true, afterMs: 0 };
    kv.set = async (key, v) => {
      const { refuses, afterMs } = storage;
      if (key.startsWith('progress/') && afterMs) await new Promise((resolve) => setTimeout(resolve, afterMs));
      if (key.startsWith('progress/') && refuses) throw new DOMException('full', 'QuotaExceededError');
      return set(key, v);
    };
    const tapB = () => d.controller.open(B, { ...real(['g1']), bookId: B.id });
    return { ...d, storage, tapB, found, attached };
  }

  test('refused: it says so, and the next tap stores the place heard by then', async () => {
    const d = await loose();
    const failure = await d.tapB().catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(PlaceNotSavedError);
    expect((failure as PlaceNotSavedError).title).toBe('One');
    expect([d.state().bookId, place(d.kv), place(d.kv, B.id)]).toEqual([null, 'f3@20', undefined]);
    at(70);
    d.player.hear(3, 30);
    d.storage.refuses = false;
    await d.tapB();
    expect([d.state().bookId, place(d.kv), place(d.kv, B.id)]).toEqual([B.id, 'f3@30', undefined]);
    expect(d.local().listenedAt).toBe(iso(70));
  });

  test('refused twice, and nothing heard since: stored with the time it was heard at', async () => {
    const d = await loose();
    for (const min of [70, 80]) {
      at(min);
      await expect(d.tapB()).rejects.toThrow(PlaceNotSavedError);
    }
    // As once later listening elsewhere is known: this place must not be put after it.
    const later = d.sync.later.bind(d.sync);
    vi.spyOn(d.sync, 'later').mockImplementation((id, ms) => later(id, Math.max(ms, START + 85 * MIN)));
    at(120);
    d.storage.refuses = false;
    await d.tapB();
    expect([place(d.kv), d.local().listenedAt]).toEqual(['f3@25', iso(65)]);
  });

  test('refused, then the files are found: the sound goes on, and its place is stored', async () => {
    const d = await loose();
    await expect(d.tapB()).rejects.toThrow(PlaceNotSavedError);
    d.storage.refuses = false;
    at(70);
    d.player.hear(3, 30);
    d.found();
    await d.attached;
    await settle();
    expect([d.state().bookId, d.state().playing, place(d.kv)]).toEqual([BOOK, true, 'f3@30']);
    expect(d.player.sources).toEqual([]); // not loaded anew
  });

  test('refused: what waits for the place still waits, and ends with the next tap', async () => {
    const d = await loose();
    await expect(d.tapB()).rejects.toThrow(PlaceNotSavedError);
    // Not a promise that is over already: waiting for that, again and again, would freeze the page.
    const { hold } = d.controller as unknown as { hold: { over: Promise<void> } | null };
    let over = false;
    void hold!.over.then(() => (over = true));
    await settle();
    expect(over).toBe(false);
    d.storage.refuses = false;
    await d.tapB();
    await settle();
    expect(over).toBe(true);
  });

  test('refused, then Bard leaves the screen: nothing of it is stored later', async () => {
    const d = await loose();
    await expect(d.tapB()).rejects.toThrow(PlaceNotSavedError);
    await d.controller.detach(); // native has the place again, and hears on
    d.controller.resume();
    d.storage.refuses = false;
    await d.tapB();
    expect([d.state().bookId, place(d.kv)]).toEqual([B.id, 'f3@20']);
  });

  test('a second tap while the first one is being refused: the place is stored before the last book opens', async () => {
    const d = await loose();
    d.storage.afterMs = 50;
    const first = d.tapB();
    await vi.advanceTimersByTimeAsync(10);
    const second = d.controller.open({ id: 'book-3', title: 'Three' } as Book, { ...real(['h1']), bookId: 'book-3' });
    d.storage.refuses = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect([(await first).kind, (await second).kind]).toEqual(['superseded', 'none']);
    expect([d.state().bookId, place(d.kv), place(d.kv, B.id)]).toEqual(['book-3', 'f3@25', undefined]);
  });

  test('a second tap while the place of the first one is being stored: the last book opens', async () => {
    const d = await loose();
    Object.assign(d.storage, { refuses: false, afterMs: 50 });
    const first = d.tapB();
    await vi.advanceTimersByTimeAsync(10);
    const second = d.controller.open({ id: 'book-3', title: 'Three' } as Book, { ...real(['h1']), bookId: 'book-3' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await first).kind).toBe('superseded');
    await second;
    expect([d.state().bookId, place(d.kv)]).toEqual(['book-3', 'f3@25']);
  });
});

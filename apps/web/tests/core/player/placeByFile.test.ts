/**
 * Plan 1.6.1: a listening place is an audio file and a time within it, so
 * lengths that change and folders that change never move it. Real controllers
 * on real sync engines over one in-memory Drive. Each file here lasts an hour.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DriveClient } from '../../../src/core/drive/driveClient';
import { LibraryIndex, type IndexEntry } from '../../../src/core/library/index';
import { PlayerController, type ControllerState, type FreshParts, type PositionMove } from '../../../src/core/player/controller';
import { DEFAULT_SETTINGS } from '../../../src/core/player/rules';
import { partsOfEntry } from '../../../src/core/sync/place';
import type { ProgressRecord } from '../../../src/core/sync/records';
import { SyncEngine, type AppDataStore } from '../../../src/core/sync/syncEngine';
import type { Book } from '../../../src/core/types';
import type { KeyValueStore, PlatformPlayer, PlayerActionHandlers, PlayerState, PlaySource } from '../../../src/platform/types';

const MIN = 60_000;
const BOOK = 'book-1';
const PROGRESS = `progress/${BOOK}.json`;
const START = Date.parse('2026-12-22T10:00:00.000Z');

class Drive implements AppDataStore {
  readonly files = new Map<string, { text: string; version: string }>();
  private version = 0;
  get = async (name: string) => this.files.get(name) ?? null;
  put = async (name: string, text: string) => {
    const version = `v${++this.version}`;
    this.files.set(name, { text, version });
    return { version };
  };
  del = async (name: string) => void this.files.delete(name);
  list = async () => [];
  record = () => JSON.parse(this.files.get(PROGRESS)!.text) as ProgressRecord;
}

class Kv implements KeyValueStore {
  readonly map = new Map<string, unknown>();
  get = async <T>(key: string) => this.map.get(key) as T | undefined;
  set = async <T>(key: string, v: T) => void this.map.set(key, v);
  del = async (key: string) => void this.map.delete(key);
  keys = async (prefix: string) => [...this.map.keys()].filter((k) => k.startsWith(prefix));
}

class Player {
  readonly canSetVolume = true;
  state: PlayerState = 'idle';
  part = 0;
  ms = 0;
  sources: PlaySource[] = [];
  handlers!: PlayerActionHandlers;
  refuse = false;
  failLoad = false;
  private onState: (s: PlayerState) => void = () => {};
  private onPosition: (part: number, ms: number) => void = () => {};
  async load(sources: PlaySource[], part: number, ms: number) {
    if (this.failLoad) throw new Error('no audio');
    Object.assign(this, { sources, part, ms });
    this.emit('loading');
    this.emit('paused');
  }
  async play() {
    if (this.refuse) throw new DOMException('tap first', 'NotAllowedError');
    this.emit('playing');
  }
  pause() {
    this.emit('paused');
  }
  async seek(part: number, ms: number) {
    Object.assign(this, { part, ms });
  }
  setRate() {}
  setVolume() {}
  setMetadata() {}
  setActionHandlers(h: PlayerActionHandlers) {
    this.handlers = h;
  }
  on(ev: string, cb: (...a: never[]) => void) {
    if (ev === 'state') this.onState = cb as never;
    if (ev === 'position') this.onPosition = cb as never;
    return () => {};
  }
  emit(s: PlayerState) {
    if (this.state === s) return;
    this.state = s;
    this.onState(s);
  }
  /** Sound reaches this place in this file. */
  hear(part: number, min: number) {
    Object.assign(this, { part, ms: min * MIN });
    this.onPosition(part, min * MIN);
  }
  /** `f2@10`: ten minutes into file f2. */
  where = () => `${this.sources[this.part]?.fileId}@${this.ms / MIN}`;
}

const bookOf = (ids: string[], kbps = 128) =>
  ({
    id: BOOK,
    kind: 'folder',
    title: BOOK,
    parts: ids.map((fileId) => ({ fileId, name: fileId, ext: 'mp3', size: 3600 * ((kbps * 1000) / 8), md5: fileId })),
    seriesId: null,
    seriesIndex: null,
    sidecars: {},
  }) as unknown as Book;

/** The entry with the lengths read from the files. */
function real(ids: string[]): IndexEntry {
  return {
    bookId: BOOK,
    partsKey: ids.join(),
    meta: { title: BOOK },
    parts: ids.map((fileId) => ({ fileId, durationMs: 60 * MIN })),
    chapters: ids.map((id, i) => ({ title: `Chapter ${id}`, startMs: i * 60 * MIN })),
  };
}

/** What `LibraryIndex` makes of it without a connection: sizes at 64 kbps. */
async function guess(ids: string[], kbps = 128): Promise<IndexEntry> {
  const no = async () => {
    throw new TypeError('Failed to fetch');
  };
  const drive = new Proxy({}, { get: () => no }) as DriveClient;
  const entry = await new LibraryIndex({ get: no, put: no, del: no, list: no }, new Kv(), drive, 3, 1e9).ensure(bookOf(ids, kbps));
  expect(entry.unread).toBe(true);
  return entry;
}

const THREE = ['f1', 'f2', 'f3'];

function device(drive: Drive, id: string, { follow = true, kv = new Kv() } = {}) {
  const net = { offline: false };
  const online = <T>(fn: () => Promise<T>) => (net.offline ? Promise.reject<T>(new TypeError('Failed to fetch')) : fn());
  const remote: AppDataStore = {
    get: (n) => online(() => drive.get(n)),
    put: (n, t) => online(() => drive.put(n, t)),
    del: (n) => online(() => drive.del(n)),
    list: drive.list,
  };
  let entry: IndexEntry | undefined;
  const sync = new SyncEngine(remote, kv, { id, name: id }, undefined, () => entry && partsOfEntry(entry));
  const player = new Player();
  /** What another look at the folder gives; null: Drive can't be asked. */
  const folder: { now: IndexEntry | null; looks: number } = { now: null, looks: 0 };
  const controller = new PlayerController({
    player: player as unknown as PlatformPlayer,
    sync,
    settings: () => ({ ...DEFAULT_SETTINGS, followLastPosition: follow }),
    sourcesFor: (_b, e) => e.parts.map((p) => ({ fileId: p.fileId, url: p.fileId })),
    lookAgain: async (): Promise<FreshParts | null> => {
      folder.looks++;
      const { now } = folder;
      return now && { entry: now, opened: () => void (entry = now) };
    },
  });
  sync.onChange(() => void sync.flush());
  let state!: ControllerState;
  let moved: PositionMove | null = null;
  controller.state.subscribe((s) => (state = s));
  controller.moved.subscribe((m) => (moved = m));
  return {
    kv,
    net,
    sync,
    player,
    controller,
    folder,
    state: () => state,
    moved: () => moved,
    local: () => kv.map.get(PROGRESS.replace('.json', '')) as ProgressRecord,
    open(e: IndexEntry) {
      entry = e;
      folder.now ??= e;
      return controller.open({ id: BOOK, title: BOOK } as Book, e);
    },
    /** Plays, and pauses this far into this file. */
    async hear(part: number, min: number) {
      await controller.togglePlay();
      player.hear(part, min);
      player.pause();
      await settle();
    },
  };
}

const settle = () => vi.advanceTimersByTimeAsync(0);
const at = (min: number) => vi.setSystemTime(START + min * MIN);
const savedAt = (r: ProgressRecord) => `${r.partFileId}@${r.partOffsetMs / MIN}`;

beforeEach(() => {
  vi.useFakeTimers();
  at(0);
});
afterEach(() => vi.useRealTimers());

/** Heard up to `min` in the file at `part`, then Bard is started again on the same device. */
async function heardThenStarted(first: IndexEntry, part: number, min: number, opts: { follow?: boolean } = {}) {
  const drive = new Drive();
  const before = device(drive, 'a', opts);
  await before.open(first);
  await before.hear(part, min);
  at(120);
  return { drive, before, d: device(drive, 'a', { ...opts, kv: before.kv }) };
}

for (const follow of [true, false]) {
  describe(`one device, ${follow ? 'following the last position' : 'asking'}`, () => {
    it('real lengths in place of guessed ones: the same file and time', async () => {
      const { d } = await heardThenStarted(await guess(THREE), 1, 10, { follow });
      await d.open(real(THREE));
      expect(d.player.where()).toBe('f2@10');
      expect(d.state()).toMatchObject({ bookMs: 70 * MIN, chapterIndex: 1, awaitingDecision: false });
      expect(d.moved()).toBeNull();
      await d.controller.saveIfChanged();
      expect(d.local().bookPositionMs).toBe(130 * MIN); // nothing was heard, so nothing is written
    });

    it('a file added in front, or files in another order: the same file and time', async () => {
      const { drive, d } = await heardThenStarted(real(['f2', 'f3']), 1, 10, { follow });
      await d.open(real(THREE));
      expect(d.player.where()).toBe('f3@10');
      expect(d.state().bookMs).toBe(130 * MIN);
      const again = device(drive, 'a', { follow, kv: d.kv });
      await again.open(real(['f3', 'f1', 'f2']));
      expect(again.player.where()).toBe('f3@10');
    });
  });
}

describe('a guessed length that is too short', () => {
  /** 32 kbps, so an hour is taken for half of one. */
  const short = () => guess(THREE, 32);

  it('the record names the file being heard, and it opens there again', async () => {
    const { drive, before, d } = await heardThenStarted(await short(), 0, 45);
    expect(savedAt(drive.record())).toBe('f1@45');
    // On screen it stays in this file, not in the next one.
    expect(before.state()).toMatchObject({ bookMs: 30 * MIN - 1, chapterIndex: 0 });
    await d.open(await short());
    expect(d.player.where()).toBe('f1@45');
  });

  it('skipping and the jump back after a pause stay in the file', async () => {
    const { before: d } = await heardThenStarted(await short(), 0, 45);
    await d.controller.skip(30_000);
    expect(d.player.where()).toBe('f1@45.5');
    await d.controller.skip(-60_000);
    expect(d.player.where()).toBe('f1@44.5');
    await d.controller.togglePlay(); // two hours later: jumps back
    expect(d.player.part).toBe(0);
    expect(d.player.ms).toBeGreaterThan(44 * MIN);
    d.player.hear(1, 0.1);
    d.player.pause();
    await d.controller.skip(-15_000); // f1's real end isn't known
    expect(d.player.where()).toBe('f2@0');
  });

  it('the lock screen seeks within the file being heard', async () => {
    const { before: d } = await heardThenStarted(await short(), 0, 45);
    d.player.handlers.seekTo(50 * MIN);
    await settle();
    expect(d.player.where()).toBe('f1@50');
  });
});

it('real lengths: skipping crosses into the next file and back, and ends at the end', async () => {
  const d = device(new Drive(), 'a');
  await d.open(real(THREE));
  await d.hear(0, 59.75);
  await d.controller.skip(30_000);
  expect(d.player.where()).toBe('f2@0.25');
  await d.controller.skip(-30_000);
  expect(d.player.where()).toBe('f1@59.75');
  await d.hear(2, 59.75);
  await d.controller.skip(30_000);
  expect(d.player.where()).toBe('f3@60');
});

describe('two devices whose lengths differ', () => {
  async function bOnAGuess(bPart: number, bMin: number, aPart: number, aMin: number, follow = true) {
    const drive = new Drive();
    const a = device(drive, 'a', { follow });
    const b = device(drive, 'b', { follow });
    await a.open(real(THREE));
    await a.hear(aPart, aMin);
    b.net.offline = true;
    await b.open(await guess(THREE));
    at(60);
    await b.hear(bPart, bMin);
    b.net.offline = false;
    await b.sync.flush();
    at(61);
    return { drive, a, b };
  }

  it('goes to the file the other one heard, and Undo goes back', async () => {
    const { a } = await bOnAGuess(1, 10, 0, 5);
    await a.controller.recheck();
    expect(a.player.where()).toBe('f2@10');
    expect(a.moved()).toMatchObject({ toMs: 70 * MIN, deviceName: 'b' }); // on a's own lengths
    await a.controller.undoMove();
    expect(a.player.where()).toBe('f1@5');
    expect(a.moved()).toBeNull();
  });

  it('the same place: no move and no question', async () => {
    for (const follow of [true, false]) {
      const { drive, a } = await bOnAGuess(1, 10, 1, 10, follow);
      await a.controller.recheck();
      expect(a.moved()).toBeNull();
      expect(a.state().awaitingDecision).toBe(false);
      expect(drive.record().pendingConflict).toBeUndefined();
    }
  });

  it('other files at the same time in the book: asked, and each choice lands in its file', async () => {
    const { a } = await bOnAGuess(1, 10, 2, 10, false);
    const result = await a.open(real(THREE));
    if (result.kind !== 'conflict') throw new Error(result.kind);
    expect(result.entries.map((e) => e.partFileId)).toEqual(['f2', 'f3']);
    await a.controller.choose(result.entries[0]!);
    expect(a.player.where()).toBe('f2@10');
  });
});

describe('the file of the place is not in the book', () => {
  it('an old list of files: Drive is asked, and the place is in the new one', async () => {
    const drive = new Drive();
    const a = device(drive, 'a');
    await a.open(real(['f0', ...THREE]));
    await a.hear(0, 20);
    const b = device(drive, 'b');
    b.folder.now = real(['f0', ...THREE]);
    await b.open(real(THREE));
    expect(b.folder.looks).toBe(1);
    expect(b.player.where()).toBe('f0@20');
    expect(b.state()).toMatchObject({ bookMs: 20 * MIN, totalMs: 240 * MIN });
    expect(b.moved()?.missing).toBeUndefined();
  });

  it('also while the book is open and paused', async () => {
    const drive = new Drive();
    const b = device(drive, 'b');
    await b.open(real(THREE));
    await b.hear(0, 5);
    at(30);
    const a = device(drive, 'a');
    await a.open(real(['f0', ...THREE]));
    await a.hear(0, 20);
    b.folder.now = real(['f0', ...THREE]);
    await b.controller.recheck();
    expect(b.player.where()).toBe('f0@20');
    await b.controller.undoMove();
    expect(b.player.where()).toBe('f1@5');
  });

  it('the new list does not load: back to the old one, at the old place', async () => {
    const drive = new Drive();
    const b = device(drive, 'b');
    await b.open(real(THREE));
    await b.hear(0, 5);
    at(30);
    const a = device(drive, 'a');
    await a.open(real(['f0', ...THREE]));
    await a.hear(0, 20);
    b.folder.now = real(['f0', ...THREE]);
    b.player.failLoad = true;
    await b.controller.recheck();
    expect(b.state().totalMs).toBe(180 * MIN);
    expect(b.player.where()).toBe('f1@5');
  });

  /** Ten minutes into f2, which then goes. */
  const goneFile = (opts: { follow?: boolean } = {}) => heardThenStarted(real(THREE), 1, 10, opts);
  const LEFT = ['f1', 'f3'];

  for (const follow of [true, false]) {
    it(`goes to about the same time and says so (${follow ? 'following' : 'asking'})`, async () => {
      const { d } = await goneFile({ follow });
      await d.open(real(LEFT));
      expect(d.folder.looks).toBe(1);
      expect(d.player.where()).toBe('f3@10');
      expect(d.moved()).toEqual({ bookId: BOOK, toMs: 70 * MIN, deviceName: '', previous: null, missing: 'gone' });
    });
  }

  it('Drive cannot be asked: the message does not say the file is gone', async () => {
    const { d } = await goneFile();
    d.controller['lookAgain' as never] = (async () => null) as never;
    await d.open(real(LEFT));
    expect(d.moved()?.missing).toBe('unknown');
  });

  it('nothing but sound or a move writes the new place', async () => {
    const { drive, before, d } = await goneFile();
    const { partFileId, partOffsetMs, bookPositionMs, listenedAt } = before.local();
    const recorded = { partFileId, partOffsetMs, bookPositionMs, listenedAt };
    const unchanged = async () => {
      await settle();
      expect(d.local()).toMatchObject(recorded);
      expect(drive.record()).toMatchObject(recorded);
    };
    await d.open(real(LEFT));
    await d.controller.saveIfChanged();
    await unchanged();
    d.controller.setSpeed(1.5);
    await d.controller.saveIfChanged();
    await unchanged();
    expect(drive.record().speed).toBe(1.5);
    await d.controller.markFinished(true);
    await unchanged();
    await d.controller.markFinished(false);
    await unchanged();
    d.player.refuse = true; // it jumps back before it starts, and is refused
    await expect(d.controller.togglePlay()).rejects.toThrow();
    await d.controller.saveNow();
    await unchanged();
    await d.controller.recheck();
    await unchanged();
    expect(d.player.sources[d.player.part]!.fileId).toBe('f3');

    d.player.refuse = false;
    await d.hear(1, 11);
    expect(savedAt(drive.record())).toBe('f3@11');
    expect(drive.record().listenedAt).not.toBe(listenedAt);
  });

  it('a move by the user counts as well', async () => {
    const { drive, d } = await goneFile();
    await d.open(real(LEFT));
    await d.controller.seekBook(20 * MIN);
    await d.controller.saveIfChanged();
    await settle();
    expect(savedAt(drive.record())).toBe('f1@20');
  });

  it('put back in the folder: the place is there again', async () => {
    const { drive, d } = await goneFile();
    await d.open(real(LEFT));
    await d.controller.saveIfChanged();
    const later = device(drive, 'a', { kv: d.kv });
    await later.open(real(THREE));
    expect(later.player.where()).toBe('f2@10');
    expect(later.moved()).toBeNull();
  });

  it('moved there from another device: the message, with Undo', async () => {
    const drive = new Drive();
    const b = device(drive, 'b');
    await b.open(real(LEFT));
    await b.hear(0, 5);
    at(30);
    const a = device(drive, 'a');
    await a.open(real(THREE));
    await a.hear(1, 10);
    await b.controller.recheck();
    expect(b.moved()).toMatchObject({ missing: 'gone', deviceName: 'a', previous: { partFileId: 'f1' } });
    await b.controller.undoMove();
    expect(b.player.where()).toBe('f1@5');
    expect(b.moved()).toBeNull();
  });
});

describe('review of task 2', () => {
  it('the last file is gone: not at the very end, where opening would finish the book', async () => {
    const { d } = await heardThenStarted(real(THREE), 2, 50);
    await d.open(real(['f1', 'f2']));
    expect(d.player.where()).toBe(`f2@${60 - 1 / 6}`);
  });

  it.each(['error', 'paused'] as const)('Play and then %s before any sound: the recorded place stays', async (state) => {
    const { d, drive } = await heardThenStarted(real(THREE), 1, 10);
    await d.open(real(['f1', 'f3']));
    await d.controller.togglePlay();
    d.player.emit(state);
    await settle();
    expect(savedAt(drive.record())).toBe('f2@10');
  });

  /** Another window's newer record is chosen (`lifecycle.ts`) while Drive is asked for its file. */
  async function choosing() {
    const b = device(new Drive(), 'b', { follow: false });
    await b.open(real(THREE));
    await b.hear(0, 5);
    at(30);
    const when = new Date(START + 30 * MIN).toISOString();
    const theirs = { partFileId: 'f0', partOffsetMs: 20 * MIN, bookPositionMs: 20 * MIN, listenedAt: when, updatedAt: when };
    const record = { ...b.local(), ...theirs, speed: 2, finished: true };
    let answer!: (f: FreshParts) => void;
    b.controller['lookAgain' as never] = (() => new Promise((r) => (answer = r))) as never;
    const chosen = b.controller.choose({ ...record, record }, b.controller.decisionToken()!);
    await settle();
    return { b, chosen, answer: () => answer({ entry: real(['f0', ...THREE]), opened: () => {} }) };
  }

  it('while Drive is asked for the file, nothing plays and nothing is saved', async () => {
    const { b, chosen, answer } = await choosing();
    await b.controller.togglePlay();
    expect(b.state().playing).toBe(false);
    await b.controller.saveIfChanged();
    await settle();
    expect(b.local()).toMatchObject({ partFileId: 'f1', finished: false, speed: 1 });
    answer();
    await chosen;
    expect(b.player.where()).toBe('f0@20');
    expect(b.state().awaitingDecision).toBe(false);
  });

  it('it does not load: everything as it was, and usable', async () => {
    const { b, chosen, answer } = await choosing();
    b.player.failLoad = true;
    const failed = expect(chosen).rejects.toThrow('no audio');
    answer();
    await failed;
    expect(b.state()).toMatchObject({ awaitingDecision: false, speed: 1 });
    await b.controller.saveIfChanged();
    await settle();
    expect(b.local()).toMatchObject({ partFileId: 'f1', partOffsetMs: 5 * MIN, finished: false, speed: 1 });
  });

  it('the message goes when a place that is there is chosen', async () => {
    const { d } = await heardThenStarted(real(THREE), 1, 10, { follow: false });
    await d.open(real(['f1', 'f3']));
    const record = { ...d.local(), partFileId: 'f1', partOffsetMs: 20 * MIN, bookPositionMs: 20 * MIN };
    await d.controller.choose({ ...record, record });
    expect(d.player.where()).toBe('f1@20');
    expect(d.moved()).toBeNull();
  });

  it('a file that became shorter: skipping counts from where the audio stands', async () => {
    const { d } = await heardThenStarted(real(THREE), 1, 50);
    Object.assign(d.player, { where: () => ({ partIndex: 1, offsetMs: 29 * MIN }) });
    await d.open(real(THREE));
    await d.controller.skip(-60_000);
    expect(d.player.ms).toBe(28 * MIN);
  });
});

it('bookmarks: the place being heard, any other time, and back', async () => {
  const d = device(new Drive(), 'a');
  await d.open(await guess(THREE, 32));
  await d.hear(0, 45);
  const here = d.controller.placeAt(d.state().bookMs);
  expect(here).toMatchObject({ partFileId: 'f1', partOffsetMs: 45 * MIN });
  expect(d.controller.placeAt(35 * MIN)).toEqual({ partFileId: 'f2', partOffsetMs: 5 * MIN, bookPositionMs: 35 * MIN });
  await d.controller.seekBook(0);
  await d.controller.seekPlace(here);
  expect(d.player.where()).toBe('f1@45');
  await d.controller.seekPlace({ bookPositionMs: 35 * MIN }); // from an older Bard
  expect(d.player.where()).toBe('f2@5');
});

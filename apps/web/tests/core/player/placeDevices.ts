/**
 * Plan 1.6.1: devices with a real controller and a real sync engine over one
 * in-memory Drive, for the tests of places by audio file. Each file of the
 * book lasts an hour, unless a test says otherwise.
 */
import type { Narration } from '../../../src/core/reading/narration';
import { expect, vi } from 'vitest';
import type { DriveClient } from '../../../src/core/drive/driveClient';
import { LibraryIndex, type IndexEntry } from '../../../src/core/library/index';
import { PlayerController, type ControllerDeps, type ControllerState, type FreshParts, type PositionMove } from '../../../src/core/player/controller';
import { DEFAULT_SETTINGS } from '../../../src/core/player/rules';
import { partsOfEntry } from '../../../src/core/sync/place';
import type { PendingOpenResult, ProgressRecord } from '../../../src/core/sync/records';
import { SyncEngine, type AppDataStore } from '../../../src/core/sync/syncEngine';
import { createServices } from '../../../src/app/services';
import type { AppContext, ConflictEntry } from '../../../src/ui/stores/app';
import type { Book } from '../../../src/core/types';
import type { KeyValueStore, PlatformPlayer, PlayerActionHandlers, PlayerState, PlaySource } from '../../../src/platform/types';

export const MIN = 60_000;
export const BOOK = 'book-1';
export const PROGRESS = `progress/${BOOK}.json`;
export const START = Date.parse('2026-12-22T10:00:00.000Z');

export class Drive implements AppDataStore {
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

export class Kv implements KeyValueStore {
  readonly map = new Map<string, unknown>();
  get = async <T>(key: string) => this.map.get(key) as T | undefined;
  set = async <T>(key: string, v: T) => void this.map.set(key, v);
  del = async (key: string) => void this.map.delete(key);
  keys = async (prefix: string) => [...this.map.keys()].filter((k) => k.startsWith(prefix));
}

export class Player {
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

export const bookOf = (ids: string[], kbps = 128) =>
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
export function real(ids: string[]): IndexEntry {
  return {
    bookId: BOOK,
    partsKey: ids.join(),
    meta: { title: BOOK },
    parts: ids.map((fileId) => ({ fileId, durationMs: 60 * MIN })),
    chapters: ids.map((id, i) => ({ title: `Chapter ${id}`, startMs: i * 60 * MIN })),
  };
}

/** What `LibraryIndex` makes of it without a connection: sizes at 64 kbps. */
export async function guess(ids: string[], kbps = 128): Promise<IndexEntry> {
  const no = async () => {
    throw new TypeError('Failed to fetch');
  };
  const drive = new Proxy({}, { get: () => no }) as DriveClient;
  const entry = await new LibraryIndex({ get: no, put: no, del: no, list: no }, new Kv(), drive, 3, 1e9).ensure(bookOf(ids, kbps));
  expect(entry.unread).toBe(true);
  return entry;
}

export const THREE = ['f1', 'f2', 'f3'];

export function device(drive: AppDataStore, id: string, { follow = true, kv = new Kv(), lookAgain = undefined as (() => Promise<IndexEntry | null>) | undefined, owns = undefined as (() => boolean) | undefined, narration = undefined as Narration | undefined, heldPage = undefined as ControllerDeps['heldPage'], code = { SyncEngine, PlayerController } } = {}) {
  const net = { offline: false };
  const online = <T>(fn: () => Promise<T>) => (net.offline ? Promise.reject<T>(new TypeError('Failed to fetch')) : fn());
  const remote: AppDataStore = {
    get: (n) => online(() => drive.get(n)),
    put: (n, t, may) => online(() => drive.put(n, t, may)),
    del: (n) => online(() => drive.del(n)),
    list: drive.list,
  };
  let entry: IndexEntry | undefined;
  const sync = new code.SyncEngine(remote, kv, { id, name: id }, undefined, () => narration?.parts ?? (entry && partsOfEntry(entry)));
  const player = new Player();
  /** What another look at the folder gives; null: Drive can't be asked. */
  const folder: { now: IndexEntry | null; looks: number } = { now: null, looks: 0 };
  const controller = new code.PlayerController({
    player: player as unknown as PlatformPlayer,
    sync,
    settings: () => ({ ...DEFAULT_SETTINGS, followLastPosition: follow }),
    sourcesFor: (_b, e) => e.parts.map((p) => ({ fileId: p.fileId, url: p.fileId })),
    ...(narration ? { partsFor: () => narration.parts } : {}),
    ...(heldPage ? { heldPage } : {}),
    ...(owns ? { ownsPlace: async () => owns(), mayCommand: async () => owns() } : {}),
    lookAgain: async (): Promise<FreshParts | null> => {
      folder.looks++;
      const now = lookAgain ? await lookAgain() : folder.now;
      return now && { entry: now, opened: () => void (entry = now) };
    },
  });
  sync.onChange(() => void sync.flush());
  // As the app does: places that differ are settled, or asked about, at once.
  sync.onConflict((bookId) => {
    if (controller.currentBookId !== bookId) return;
    if (follow) return void controller.recheck();
    const token = controller.decisionToken() ?? undefined;
    void sync.open(bookId).then((r) => {
      if (r.kind === 'conflict' || r.kind === 'other-device') void controller.requestDecision(r, token);
    });
  });
  let state!: ControllerState;
  let moved: PositionMove | null = null;
  controller.state.subscribe((s) => (state = s));
  controller.moved.subscribe((m) => (moved = m));
  let asked: PendingOpenResult | null = null;
  controller.decision.subscribe((d) => (asked = d));
  const services = createServices({ sync, controller } as unknown as AppContext);
  return {
    kv,
    net,
    sync,
    player,
    controller,
    folder,
    state: () => state,
    moved: () => moved,
    /** The question on screen. */
    asked: () => asked,
    /** Taps one of the places asked about, as `ConflictHost` does; `null` is "Stay here" without a place here. */
    answer(place: ConflictEntry | ProgressRecord | null) {
      if (asked?.kind !== 'conflict') return controller.choose(place ?? { bookPositionMs: 0 }, controller.decisionToken()!);
      return services.chooseConflict(place as ConflictEntry);
    },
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

export const settle = () => vi.advanceTimersByTimeAsync(0);
export const at = (min: number) => vi.setSystemTime(START + min * MIN);
export const savedAt = (r: ProgressRecord) => `${r.partFileId}@${r.partOffsetMs / MIN}`;

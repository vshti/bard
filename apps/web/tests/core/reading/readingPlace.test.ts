/**
 * Plan 4.2 Task 3: which page counts. Real sync engines of two devices over
 * one Drive in memory, with a connection that comes and goes.
 */
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { heldKey, ReadingPlace, type PlaceState } from '../../../src/core/reading/readingPlace';
import { partsOf, toFilePlace, toTextPlace, PAGE_UNITS, type Chapter } from '../../../src/core/reading/units';
import { equalPlace, type FilePlace } from '../../../src/core/sync/place';
import type { ProgressRecord } from '../../../src/core/sync/records';
import { SyncEngine, type AppDataStore } from '../../../src/core/sync/syncEngine';
import { Kv } from '../../fakes/kv';

const BOOK = 'e1';
const FILE = `progress/${BOOK}.json`;
const START = Date.parse('2026-12-28T08:00:00.000Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** Ten chapters of ten pages, and a map between the fifth and sixth. */
const chapters: Chapter[] = Array.from({ length: 10 }, (_, i) => ({ path: `c${i}.xhtml`, units: 10 * PAGE_UNITS }));
const PAGES = 100;
const book = partsOf(BOOK, chapters, true);
/** Page 0 to 99 as a place. */
const at = (page: number): FilePlace => toFilePlace({ chapter: Math.floor(page / 10), unit: (page % 10) * PAGE_UNITS }, BOOK, chapters);
const pageOf = (p: FilePlace): number => {
  const { chapter, unit } = toTextPlace(p, BOOK, chapters);
  return chapter * 10 + Math.floor(unit / PAGE_UNITS);
};

class Drive {
  readonly files = new Map<string, { text: string; version: string }>();
  private version = 0;
  put(name: string, text: string): { version: string } {
    const version = `v${String(++this.version).padStart(6, '0')}`;
    this.files.set(name, { text, version });
    return { version };
  }
  get record(): ProgressRecord | null {
    const file = this.files.get(FILE);
    return file ? (JSON.parse(file.text) as ProgressRecord) : null;
  }
}

let drive: Drive;
const devices: Device[] = [];

class Device {
  readonly local = new Kv();
  online = true;
  /** Requests go out but nothing comes back. */
  hangs = false;
  follow = true;
  /** The page on the screen. */
  page = 0;
  place!: ReadingPlace;
  sync!: SyncEngine;
  /** Every page that was reached by a turn. */
  readonly read = new Set<number>();
  moves: number[] = [];
  answers = 0;
  /** How long Drive takes. */
  delay = 50;
  /** How often Drive was tried. */
  reaches = 0;
  /** So many times the page can't be shown. */
  failGoTo = 0;

  constructor(readonly name: string) {
    devices.push(this);
    this.boot();
  }
  boot(): void {
    const reach = async <T>(what: () => T): Promise<T> => {
      if (this.hangs) return new Promise(() => {});
      await new Promise((r) => setTimeout(r, this.delay));
      if (!this.online) throw new TypeError('Failed to fetch');
      return what();
    };
    const remote: AppDataStore = {
      get: (name) => reach(() => drive.files.get(name) ?? null),
      put: (name, text) => reach(() => drive.put(name, text)),
      del: (name) => reach(() => void drive.files.delete(name)),
      list: () => reach(() => []),
    };
    this.sync = new SyncEngine(remote, this.local, { id: this.name, name: this.name }, () => new Date(), () => book);
    // As the app does it: a few seconds after the last turn.
    let timer: ReturnType<typeof setTimeout> | undefined;
    this.sync.onChange(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void this.sync.flush(), 3000);
    });
  }
  async open(known?: FilePlace): Promise<void> {
    this.place = new ReadingPlace({
      sync: this.sync,
      local: this.local,
      bookId: BOOK,
      follow: () => this.follow,
      parts: () => book,
      goTo: async (p) => {
        if (this.failGoTo-- > 0) throw new Error('the chapter is not here');
        this.page = pageOf(p);
        this.moves.push(this.page);
      },
      reachable: async () => {
        this.reaches++;
        if (this.hangs) return new Promise(() => {});
        await new Promise((r) => setTimeout(r, this.delay));
        return this.online;
      },
      now: () => Date.now(),
    });
    const place = await this.place.start(known);
    this.page = place ? pageOf(place) : 0;
  }
  async turn(by = 1): Promise<void> {
    this.page = Math.min(PAGES - 1, Math.max(0, this.page + by));
    this.read.add(this.page);
    const done = this.place.turned({ place: at(this.page), atEnd: this.page === PAGES - 1 });
    await vi.advanceTimersByTimeAsync(0);
    await done;
  }
  close(): void {
    this.place.stop();
  }
  /** Closed at once, and opened later: only what is stored survives. */
  async restart(): Promise<void> {
    this.close();
    this.boot();
    await this.open();
  }
  get state(): PlaceState {
    return get(this.place.state);
  }
  get stored(): ProgressRecord | undefined {
    return this.local.map.get(`progress/${BOOK}`) as ProgressRecord | undefined;
  }
}

const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
/** What the reader taps, and the second Drive takes to hear of it. */
const tap = (answer: Promise<void>): Promise<unknown> => Promise.all([answer, pass(SECOND)]);
/** A device that has read to `page`, and Drive knows. */
async function readTo(d: Device, page: number): Promise<void> {
  if (!d.place) await d.open();
  await pass(SECOND);
  await d.turn(page - d.page);
  await pass(5 * SECOND);
}

let boox: Device;
let phone: Device;

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  drive = new Drive();
  boox = new Device('Boox');
  phone = new Device('Phone');
});
afterEach(() => {
  for (const d of devices.splice(0)) d.place?.stop();
  vi.useRealTimers();
});

const heldOf = (d: Device): unknown => d.local.map.get(heldKey(BOOK));

/** The usual evening: read on the Boox to page 20, asleep, then on the phone to page 40. */
async function readOnElsewhere(): Promise<void> {
  await readTo(boox, 20);
  boox.online = false;
  await pass(HOUR);
  await phone.open();
  await pass(SECOND);
  expect(phone.page).toBe(20);
  await readTo(phone, 40);
  expect(pageOf(drive.record!)).toBe(40);
  phone.close();
  await pass(HOUR);
}

describe('opening a book', () => {
  test('a new book starts at its first page, and writes nothing', async () => {
    await boox.open();
    await pass(MINUTE);
    expect(boox.page).toBe(0);
    expect(boox.moves).toEqual([]);
    expect(boox.state).toEqual({ drive: 'asked', bar: null });
    expect(drive.files.size).toBe(0);
    expect([...boox.local.map.keys()].filter((k) => !k.startsWith('syncbase/'))).toEqual([]);
  });

  test('a turn counts, and reaches Drive after a moment', async () => {
    await readTo(boox, 7);
    expect(drive.record).toMatchObject({ partFileId: 'e1!c0.xhtml', partOffsetMs: 7 * 90_000, bookPositionMs: 7 * 90_000, finished: false, deviceId: 'Boox' });
    expect(boox.local.map.has(heldKey(BOOK))).toBe(false);
  });

  test('on a new device the page the library shows is there at once, and Drive puts it right without a word', async () => {
    await readTo(boox, 30);
    await phone.open(at(28));
    expect(phone.page).toBe(28);
    await pass(SECOND);
    expect(phone.page).toBe(30);
    expect(phone.state).toEqual({ drive: 'asked', bar: null });
    const before = JSON.stringify(drive.record);
    await pass(MINUTE);
    expect(JSON.stringify(drive.record)).toBe(before);
  });

  test('on a new device without that, too', async () => {
    await readTo(boox, 30);
    await phone.open();
    expect(phone.page).toBe(0);
    await pass(SECOND);
    expect(phone.page).toBe(30);
    expect(phone.state.bar).toBeNull();
  });

  test('a page turned on a new device before Drive answers is not counted over the place there', async () => {
    await readTo(boox, 30);
    phone.online = false;
    await phone.open();
    await phone.turn();
    phone.online = true;
    await pass(5 * SECOND);
    expect(phone.page).toBe(1);
    expect(phone.state.bar).toEqual({ kind: 'elsewhere', toMs: 30 * 90_000, deviceName: 'Boox' });
    expect(pageOf(drive.record!)).toBe(30);
    // Closed without an answer: asked again the next time.
    await phone.restart();
    await pass(5 * SECOND);
    expect(phone.page).toBe(1);
    expect(phone.state.bar?.kind).toBe('elsewhere');
    await tap(phone.place.goThere());
    expect(phone.page).toBe(30);
    await pass(MINUTE);
    expect(pageOf(drive.record!)).toBe(30);
  });

  test('leafing through the book on a new device keeps it from moving', async () => {
    await readTo(boox, 30);
    await phone.open();
    phone.place.jumped();
    await pass(SECOND);
    expect(phone.moves).toEqual([]);
    expect(phone.state.bar).toMatchObject({ kind: 'elsewhere', deviceName: 'Boox' });
    await tap(phone.place.goThere());
    expect(phone.page).toBe(30);
  });
});

describe('waking up', () => {
  test('without a turn: Bard goes to the newer place, with Undo', async () => {
    await readOnElsewhere();
    boox.place.woke();
    expect(boox.state.drive).toBe('asking');
    await pass(3 * SECOND);
    expect(boox.page).toBe(20);
    boox.online = true;
    await pass(5 * SECOND);
    expect(boox.page).toBe(40);
    expect(boox.state).toEqual({ drive: 'asked', bar: { kind: 'moved', toMs: 40 * 90_000, deviceName: 'Phone' } });
    await tap(boox.place.undo());
    expect(boox.page).toBe(20);
    expect(boox.state.bar).toBeNull();
    await pass(5 * SECOND);
    expect(pageOf(drive.record!)).toBe(20);
  });

  test('the bar about a move goes by itself, and so does its Undo', async () => {
    await readOnElsewhere();
    boox.online = true;
    boox.place.woke();
    await pass(SECOND);
    expect(boox.state.bar?.kind).toBe('moved');
    await pass(16 * SECOND);
    expect(boox.state.bar).toBeNull();
    await tap(boox.place.undo());
    expect(boox.page).toBe(40);
  });

  test('with pages turned: the page stays, both places survive, and the reader is asked', async () => {
    await readOnElsewhere();
    boox.place.woke();
    await boox.turn();
    await boox.turn();
    expect(boox.stored && pageOf(boox.stored)).toBe(20);
    boox.online = true;
    await pass(MINUTE);
    expect(boox.page).toBe(22);
    expect(boox.moves).toEqual([]);
    expect(boox.state).toEqual({ drive: 'asked', bar: { kind: 'elsewhere', toMs: 40 * 90_000, deviceName: 'Phone' } });
    expect(pageOf(drive.record!)).toBe(40);
    // Reading on is no answer.
    await boox.turn();
    await pass(MINUTE);
    expect(boox.state.bar?.kind).toBe('elsewhere');
    expect(pageOf(drive.record!)).toBe(40);
  });

  test('… Go there, then Undo', async () => {
    await readOnElsewhere();
    boox.place.woke();
    await boox.turn(2);
    boox.online = true;
    await pass(5 * SECOND);
    await tap(boox.place.goThere());
    expect(boox.page).toBe(40);
    expect(boox.state.bar).toEqual({ kind: 'moved', toMs: 40 * 90_000, deviceName: 'Phone' });
    expect(boox.local.map.has(heldKey(BOOK))).toBe(false);
    await tap(boox.place.undo());
    expect(boox.page).toBe(22);
    await pass(5 * SECOND);
    expect(pageOf(drive.record!)).toBe(22);
    await boox.turn();
    await pass(5 * SECOND);
    expect(pageOf(drive.record!)).toBe(23);
  });

  test('… Go there, and read on', async () => {
    await readOnElsewhere();
    boox.place.woke();
    await boox.turn(2);
    boox.online = true;
    await pass(5 * SECOND);
    await tap(boox.place.goThere());
    await boox.turn();
    await pass(5 * SECOND);
    expect(drive.record).toMatchObject({ deviceId: 'Boox', bookPositionMs: 41 * 90_000 });
    expect(drive.record!.pendingConflict).toBeUndefined();
  });

  test('… Stay here', async () => {
    await readOnElsewhere();
    boox.place.woke();
    await boox.turn(2);
    boox.online = true;
    await pass(5 * SECOND);
    await tap(boox.place.stayHere());
    expect(boox.state.bar).toBeNull();
    expect(boox.page).toBe(22);
    await pass(5 * SECOND);
    expect(pageOf(drive.record!)).toBe(22);
    // And the phone follows.
    await phone.restart();
    await pass(5 * SECOND);
    expect(phone.page).toBe(22);
  });

  test('no newer place elsewhere: the pages turned count at once, with the time they were read', async () => {
    await readTo(boox, 20);
    boox.online = false;
    await pass(HOUR);
    boox.place.woke();
    await boox.turn(3);
    const read = Date.now();
    await pass(20 * SECOND);
    boox.online = true;
    await pass(2 * MINUTE);
    expect(boox.state).toEqual({ drive: 'asked', bar: null });
    expect(pageOf(drive.record!)).toBe(23);
    expect(Date.parse(drive.record!.listenedAt!)).toBeLessThanOrEqual(read);
  });

  test('the phone reads between two sleeps, and its clock is ahead', async () => {
    await readTo(boox, 20);
    boox.online = false;
    vi.setSystemTime(Date.now() + 10 * MINUTE);
    await phone.open();
    await pass(SECOND);
    await readTo(phone, 40);
    phone.close();
    vi.setSystemTime(Date.now() - 9 * MINUTE);
    boox.online = true;
    boox.place.woke();
    await pass(SECOND);
    expect(boox.page).toBe(40);
    boox.online = false;
    boox.place.woke();
    await boox.turn();
    boox.online = true;
    await pass(2 * MINUTE);
    expect(boox.state.bar).toBeNull();
    expect(pageOf(drive.record!)).toBe(41);
  });

  test('the same place elsewhere, a few lines on: no word about it', async () => {
    await readTo(boox, 20);
    await pass(HOUR);
    await phone.open();
    await pass(SECOND);
    const near = { ...at(20), partOffsetMs: at(20).partOffsetMs + 15_000, bookPositionMs: at(20).bookPositionMs + 15_000 };
    await phone.place.turned({ place: near, atEnd: false });
    await pass(5 * SECOND);
    boox.place.woke();
    await pass(SECOND);
    expect(boox.state).toEqual({ drive: 'asked', bar: null });
    await pass(MINUTE);
    expect(equalPlace(drive.record!, near)).toBe(true);
  });

  test('following is off: Bard asks, also without a turn', async () => {
    await readOnElsewhere();
    boox.follow = false;
    boox.online = true;
    boox.place.woke();
    await pass(SECOND);
    expect(boox.page).toBe(20);
    expect(boox.state.bar?.kind).toBe('elsewhere');
    await tap(boox.place.stayHere());
    await pass(5 * SECOND);
    expect(pageOf(drive.record!)).toBe(20);
  });

  test('nobody said that the device slept: the first turn after a long time asks too', async () => {
    await readOnElsewhere();
    boox.online = true;
    await boox.turn();
    expect(boox.state.drive).toBe('asking');
    await pass(SECOND);
    expect(boox.page).toBe(21);
    expect(boox.state.bar?.kind).toBe('elsewhere');
    expect(pageOf(drive.record!)).toBe(40);
  });
});

describe('the connection', () => {
  test('comes back after a while: Drive is tried at 1, 2, 4, 8 and 15 seconds, and says so after 30', async () => {
    await readOnElsewhere();
    boox.place.woke();
    await pass(29 * SECOND);
    expect(boox.state.drive).toBe('asking');
    await pass(2 * SECOND);
    expect(boox.state.drive).toBe('offline');
    boox.online = true;
    await pass(MINUTE);
    expect(boox.state.drive).toBe('asked');
    expect(boox.page).toBe(40);
  });

  test('is tried at once when the device says that it is there', async () => {
    await readOnElsewhere();
    boox.place.woke();
    await pass(40 * SECOND);
    boox.online = true;
    boox.place.online();
    await pass(300);
    expect(boox.page).toBe(40);
  });

  test('an upload that failed goes up once Drive answers again', async () => {
    await readTo(boox, 20);
    boox.online = false;
    await boox.turn();
    await pass(MINUTE);
    expect(pageOf(drive.record!)).toBe(20);
    boox.online = true;
    boox.place.woke();
    await pass(SECOND);
    expect(pageOf(drive.record!)).toBe(21);
  });

  test('a request that hangs holds nothing up', async () => {
    await readOnElsewhere();
    boox.online = true;
    boox.hangs = true;
    boox.place.woke();
    await pass(500);
    boox.hangs = false;
    await pass(5 * SECOND);
    expect(boox.page).toBe(40);
  });

  test('none at all, closed, and opened the next day', async () => {
    await readOnElsewhere();
    boox.place.woke();
    await boox.turn();
    await boox.turn();
    await boox.restart();
    expect(boox.page).toBe(22);
    await boox.turn();
    boox.close();
    await pass(24 * HOUR);
    boox.online = true;
    await boox.restart();
    expect(boox.page).toBe(23);
    await pass(SECOND);
    expect(boox.page).toBe(23);
    expect(boox.state.bar).toMatchObject({ kind: 'elsewhere', deviceName: 'Phone' });
  });

  test('hangs while the reader answers: the page moves at once', async () => {
    await readOnElsewhere();
    boox.place.woke();
    await boox.turn();
    boox.online = true;
    await pass(5 * SECOND);
    boox.hangs = true;
    void boox.place.goThere();
    await pass(1);
    expect(boox.page).toBe(40);
    void boox.place.undo();
    await pass(1);
    expect(boox.page).toBe(21);
    await boox.restart();
    boox.hangs = false;
    await pass(MINUTE);
    expect(boox.page).toBe(21);
  });

  test('lost while the reader answers: nothing is lost with it', async () => {
    await readOnElsewhere();
    boox.place.woke();
    await boox.turn();
    boox.online = true;
    await pass(5 * SECOND);
    boox.online = false;
    await tap(boox.place.goThere());
    expect(boox.page).toBe(40);
    await boox.turn();
    boox.online = true;
    boox.place.woke();
    await pass(MINUTE);
    expect(boox.state.bar).toBeNull();
    expect(pageOf(drive.record!)).toBe(41);
  });
});

describe('other cases', () => {
  test('Bard is closed right after a turn: the page is there again', async () => {
    await readTo(boox, 20);
    void boox.turn();
    await pass(0);
    await boox.restart();
    expect(boox.page).toBe(21);
    await pass(10 * SECOND);
    expect(pageOf(drive.record!)).toBe(21);
  });

  test('two devices read at the same time: the one that finds out asks, even if its page is a minute newer', async () => {
    await readTo(boox, 20);
    await phone.open();
    await pass(SECOND);
    await readTo(phone, 30);
    // The Boox was open all the time, and awake.
    await boox.turn();
    await pass(5 * SECOND);
    expect(boox.page).toBe(21);
    expect(boox.state.bar).toMatchObject({ kind: 'elsewhere', toMs: 30 * 90_000, deviceName: 'Phone' });
    await tap(boox.place.goThere());
    await pass(5 * SECOND);
    expect(boox.page).toBe(30);
    expect(drive.record).toMatchObject({ bookPositionMs: 30 * 90_000 });
    expect(drive.record!.pendingConflict).toBeUndefined();
  });

  test('two windows of one device', async () => {
    await readTo(boox, 20);
    const other = new Device('Boox');
    Object.assign(other, { local: boox.local });
    other.boot();
    await other.open();
    await pass(SECOND);
    await other.turn(5);
    await pass(5 * SECOND);
    boox.place.woke();
    await pass(SECOND);
    expect(boox.page).toBe(25);
    expect(pageOf(drive.record!)).toBe(25);
  });

  test('the last page ends the book, and a page back takes that back', async () => {
    await readTo(boox, 99);
    expect(drive.record!.finished).toBe(true);
    await boox.turn(-1);
    await pass(5 * SECOND);
    expect(drive.record!.finished).toBe(false);
  });

  test('the last page, turned to without a connection, ends it once that is back', async () => {
    await readTo(boox, 98);
    boox.online = false;
    boox.place.woke();
    await boox.turn();
    boox.online = true;
    await pass(MINUTE);
    expect(drive.record).toMatchObject({ finished: true, bookPositionMs: 99 * 90_000 });
  });

  test('the speed of a narrated book stays', async () => {
    drive.put(FILE, JSON.stringify({
      schemaVersion: 1, bookId: BOOK, ...at(3), speed: 1.4, finished: false, updatedAt: new Date(START - HOUR).toISOString(), deviceId: 'Tablet', deviceName: 'Tablet',
    }));
    await readTo(boox, 5);
    expect(drive.record!.speed).toBe(1.4);
  });

  test('a page turned while Drive hangs in the middle of an answer is on the disk at once', async () => {
    await readOnElsewhere();
    boox.online = true;
    boox.place.woke();
    await pass(130);
    boox.hangs = true;
    await boox.turn();
    expect((boox.local.map.get(heldKey(BOOK)) as { place: FilePlace }).place).toEqual(at(21));
  });

  test('a page turned while Bard takes over the other place is not moved away', async () => {
    await readOnElsewhere();
    boox.online = true;
    boox.place.woke();
    // While `adopt` asks Drive once more.
    await pass(130);
    void boox.turn();
    await pass(SECOND);
    expect(boox.page).toBe(21);
    expect(boox.moves).toEqual([]);
    expect(boox.state.bar?.kind).toBe('elsewhere');
    await tap(boox.place.stayHere());
    await pass(5 * SECOND);
    expect(pageOf(drive.record!)).toBe(21);
  });
});

/** Small and seeded, so that a failure can be run again. */
function random(seed: number): (n: number) => number {
  let s = seed + 1;
  return (n) => {
    s = (s * 48_271) % 2_147_483_647;
    return s % n;
  };
}

describe('anything can happen', () => {
  test.each(Array.from({ length: 6 }, (_, i) => i))('300 random stories, part %i', async (part) => {
    for (let seed = part * 50; seed < (part + 1) * 50; seed++) {
      for (const d of devices.splice(0)) d.place?.stop();
      vi.setSystemTime(START);
      drive = new Drive();
      const pair = [new Device('Boox'), new Device('Phone')];
      for (const d of pair) await d.open();
      const pick = random(seed);
      const log: string[] = [];
      for (let step = 0; step < 40; step++) {
        const d = pair[pick(2)]!;
        const what = pick(10);
        log.push(`${d.name}:${what}`);
        if (what < 4) await d.turn(pick(5) === 0 ? 7 : pick(4) === 0 ? -1 : 1);
        else if (what === 4) d.online = !d.online;
        else if (what === 5) d.place.woke();
        else if (what === 6) await d.restart();
        else if (what === 7) await tap(d.place.goThere());
        else if (what === 8) await tap(d.place.stayHere());
        else if (pick(2)) await tap(d.place.undo());
        else d.place.jumped();
        await pass([0, 100, 2 * SECOND, MINUTE, HOUR][pick(5)]!);
        const story = `seed ${seed}: ${log.join(' ')}`;
        // Every place stored anywhere was a page that somebody turned to.
        const reached = new Set([...pair[0]!.read, ...pair[1]!.read]);
        for (const r of [drive.record, pair[0]!.stored, pair[1]!.stored]) {
          if (r) expect(reached.has(pageOf(r)), story).toBe(true);
        }
      }
      // Both are connected again, one after the other, and every question is answered with "Go there".
      const story = `seed ${seed}: ${log.join(' ')}`;
      for (let round = 0; round < 3; round++) {
        for (const d of pair) {
          d.online = true;
          d.place.woke();
          await pass(20 * SECOND);
          if (d.state.bar?.kind === 'elsewhere') await Promise.all([d.place.goThere(), pass(5 * SECOND)]);
          await pass(10 * SECOND);
        }
      }
      if (!drive.record) continue;
      expect(pair[0]!.state.bar?.kind, story).not.toBe('elsewhere');
      expect(pair.map((d) => d.page), story).toEqual([pageOf(drive.record), pageOf(drive.record)]);
      expect(drive.record.pendingConflict, story).toBeUndefined();
      for (const d of pair) expect(d.local.map.has(heldKey(BOOK)), story).toBe(false);
    }
  }, 60_000);
});

describe('at the wrong moment', () => {
  test("asks on after a quick hide and show", async () => {
    await readOnElsewhere();
    boox.place.woke();
    await pass(300);
    boox.place.asleep();
    await pass(200);
    boox.place.woke();
    boox.online = true;
    await pass(10 * MINUTE);
    expect(boox.state.drive).toBe('asked');
  });
  test("asks on when the clock is set back meanwhile", async () => {
    await readOnElsewhere();
    boox.place.woke();
    await pass(500);
    vi.setSystemTime(Date.now() - HOUR);
    await pass(1000);
    boox.online = true;
    await pass(10 * MINUTE);
    expect(boox.state.drive).toBe('asked');
  });
  test("asks nothing while Bard is out of sight", async () => {
    await readOnElsewhere();
    boox.place.woke();
    await pass(20);
    boox.place.asleep();
    const n = boox.reaches;
    await pass(HOUR);
    expect(boox.reaches - n).toBe(0);
  });
  test("an answer during a look is not asked for again", async () => {
    await readOnElsewhere();
    boox.place.woke();
    await boox.turn(2);
    boox.online = true;
    await pass(5 * SECOND);
    expect(boox.state.bar?.kind).toBe('elsewhere');
    await pass(HOUR);
    boox.delay = 500;
    boox.place.woke();
    await pass(900);
    await tap(boox.place.stayHere());
    await pass(10 * SECOND);
    expect(boox.state.bar).toBeNull();
  });
  test("asks when the phone read on later by a clock that is behind", async () => {
    await readTo(boox, 20);
    await pass(MINUTE);
    boox.online = false;
    await boox.turn();
    await pass(MINUTE); // saved by the engine, queued
    const t = Date.now();
    await phone.open();
    await pass(SECOND);
    vi.setSystemTime(t - 10 * MINUTE + 5 * MINUTE); // the phone's clock is behind
    await readTo(phone, 40);
    phone.close();
    vi.setSystemTime(t + HOUR);
    expect(pageOf(drive.record!)).toBe(40);
    boox.online = true;
    boox.place.woke();
    await pass(10 * SECOND);
    expect(boox.state.bar?.kind).toBe('elsewhere');
  });
  test("asks when a page was turned here after the phone read on", async () => {
    await readTo(boox, 20);
    await phone.open();
    await pass(SECOND);
    boox.online = false; 
    await readTo(phone, 40);
    phone.close();
    await boox.turn();
    await pass(HOUR);
    boox.online = true;
    boox.place.woke();
    await pass(10 * SECOND);
    expect(boox.state.bar?.kind).toBe('elsewhere');
  });
  test("a jump while Bard takes over the other place loses neither", async () => {
    await readOnElsewhere();
    boox.online = true;
    boox.place.woke();
    await pass(130);
    boox.place.jumped();
    await pass(SECOND);
    expect(boox.state.bar?.kind).toBe('elsewhere');
    await boox.restart();
    await pass(5 * SECOND);
    expect(boox.state.bar?.kind === 'elsewhere' || boox.page === 20).toBe(true);
  });
  test("no question about an own page when the phone’s clock is ahead", async () => {
    await readTo(boox, 20);
    boox.online = false;
    vi.setSystemTime(Date.now() + 10 * MINUTE);
    await phone.open();
    await pass(SECOND);
    await readTo(phone, 40);
    phone.close();
    vi.setSystemTime(Date.now() - 9 * MINUTE);
    boox.online = true;
    boox.place.woke();
    await pass(SECOND);
    await boox.turn();
    await pass(5 * SECOND); // 41, own
    boox.online = false;
    boox.place.woke();
    await boox.turn();
    boox.online = true;
    await pass(MINUTE);
    expect(boox.state.bar).toBeNull();
  });
  test("no question about an own page when the clock was set back", async () => {
    await readTo(boox, 20);
    vi.setSystemTime(Date.now() - 10 * MINUTE);
    boox.online = false;
    boox.place.woke();
    await pass(2000);
    boox.place.asleep(); 
    vi.setSystemTime(Date.now() + MINUTE);
    boox.place.woke();
    await boox.turn(3);
    boox.online = true;
    await pass(2 * MINUTE);
    expect(boox.state.bar).toBeNull();
  });
  test("Undo from the last page elsewhere: not finished", async () => {
    await readTo(boox, 20);
    await pass(HOUR);
    await phone.open();
    await pass(SECOND);
    await readTo(phone, 99);
    phone.close();
    await pass(HOUR);
    boox.place.woke();
    await pass(SECOND);
    expect(boox.page).toBe(99);
    await tap(boox.place.undo());
    await pass(5 * SECOND);
    expect(drive.record!.finished).toBe(false);
  });
  test("Undo to the last page here: finished", async () => {
    await readTo(boox, 99);
    await pass(HOUR);
    await phone.open();
    await pass(SECOND);
    await phone.turn(-59);
    await pass(5 * SECOND);
    phone.close();
    await pass(HOUR);
    boox.place.woke();
    await pass(SECOND);
    expect(boox.page).toBe(40);
    await tap(boox.place.undo());
    await pass(5 * SECOND);
    expect(drive.record!.finished).toBe(true);
  });
  test("Stay here, finished elsewhere: not finished", async () => {
    await readTo(boox, 20);
    await pass(HOUR);
    await phone.open();
    await pass(SECOND);
    await readTo(phone, 99);
    phone.close();
    await pass(HOUR);
    boox.follow = false;
    boox.place.woke();
    await pass(SECOND);
    await tap(boox.place.stayHere());
    await pass(5 * SECOND);
    expect(drive.record!.finished).toBe(false);
  });
  test("a page that can’t be shown is tried again", async () => {
    await readOnElsewhere();
    boox.online = true;
    boox.failGoTo = 1;
    boox.place.woke();
    await pass(10 * SECOND);
    await boox.turn();
    await pass(10 * SECOND);
    expect(pageOf(drive.record!)).not.toBe(21);
  });
  test("another window’s page stays held", async () => {
    await readTo(boox, 20);
    const b = new Device('Boox'); Object.assign(b, { local: boox.local }); b.boot();
    await b.open();
    await pass(SECOND);
    await phone.open();
    await pass(SECOND);
    await readTo(phone, 40);
    phone.close();
    await pass(HOUR);
    boox.place.woke();
    await boox.turn(2);
    await pass(5 * SECOND);
    expect(boox.state.bar?.kind).toBe('elsewhere');
    expect(heldOf(boox)).toBeTruthy();
    b.place.woke();
    await pass(5 * SECOND);
    boox.close(); b.close();
    await boox.restart();
    await pass(5 * SECOND);
    expect(boox.page).toBe(22);
  });
  test("Undo stays when it can’t be stored", async () => {
    await readOnElsewhere();
    boox.online = true;
    boox.place.woke();
    await pass(3 * SECOND);
    const set = boox.local.set.bind(boox.local);
    let fail = 1;
    boox.local.set = async (k: string, v: any) => { if (fail-- > 0) throw new Error('full'); return set(k, v); };
    await Promise.all([boox.place.undo(), pass(SECOND)]);
    await boox.turn();
    await pass(HOUR);
    expect(pageOf(drive.record!)).toBe(21);
  });
  test("Go there on a conflict counts though Drive hangs", async () => {
    await readTo(boox, 20);
    await phone.open();
    await pass(SECOND);
    await readTo(phone, 40);
    await boox.turn();
    await pass(5 * SECOND);
    expect(drive.record!.pendingConflict).toBeTruthy();
    await boox.turn();
    boox.hangs = true;
    void boox.place.goThere();
    await pass(SECOND);
    expect(boox.page).toBe(40);
    await boox.restart();
    boox.hangs = false;
    expect(boox.page).toBe(40);
  });
  test("the speed survives a conflict", async () => {
    const r = { schemaVersion: 1, bookId: BOOK, speed: 1.4, finished: false, updatedAt: new Date(START - HOUR).toISOString() };
    drive.put(FILE, JSON.stringify({ ...r, ...at(3), deviceId: 'T', deviceName: 'T', pendingConflict: [{ ...at(9), deviceId: 'U', deviceName: 'U', listenedAt: new Date(START - 2 * HOUR).toISOString() }] }));
    await boox.open();
    await pass(5 * SECOND);
    await boox.turn();
    await pass(5 * SECOND);
    expect(drive.record!.speed).toBe(1.4);
  });
  test('the first turn after a night counts at once when Drive has answered', async () => {
    await readTo(boox, 20);
    await pass(HOUR);
    boox.place.woke();
    await pass(5 * SECOND);
    boox.online = false;
    await boox.turn();
    expect(heldOf(boox)).toBeUndefined();
    expect(pageOf(boox.stored!)).toBe(21);
  });
});

describe('when it was read last', () => {
  const DAY = 24 * HOUR;
  /** Read on the Boox to page 20, and then not for five weeks. */
  async function away(): Promise<number> {
    await readTo(boox, 20);
    const last = Date.parse(drive.record!.updatedAt);
    boox.close();
    await pass(35 * DAY);
    return last;
  }

  test('never, for a new book', async () => {
    await boox.open();
    await pass(SECOND);
    expect(boox.place.readBefore).toBeNull();
  });

  test('is the time before this opening, also once pages are turned', async () => {
    const last = await away();
    await boox.restart();
    await boox.turn();
    await pass(5 * SECOND);
    await boox.turn();
    expect(boox.state.drive).toBe('asked');
    expect(boox.place.readBefore).toBe(last);
  });

  test('counts what was read on another device meanwhile, whatever is turned here first', async () => {
    await away();
    await phone.open();
    await pass(SECOND);
    await readTo(phone, 40);
    const there = Date.parse(drive.record!.updatedAt);
    phone.close();
    await pass(HOUR);
    await boox.restart();
    await pass(SECOND);
    expect(boox.page).toBe(40);
    expect(boox.place.readBefore).toBe(there);

    await pass(HOUR);
    await phone.restart();
    await pass(SECOND);
    await readTo(phone, 60);
    phone.close();
    boox.online = false;
    await boox.restart();
    await boox.turn();
    boox.online = true;
    await pass(5 * SECOND);
    expect(boox.state.bar?.kind).toBe('elsewhere');
    expect(boox.place.readBefore).toBe(Date.parse(drive.record!.updatedAt));
  });

  test('is news again when the device wakes after weeks with the book open', async () => {
    await readTo(boox, 20);
    const last = Date.parse(drive.record!.updatedAt);
    boox.place.asleep();
    await pass(35 * DAY);
    boox.place.woke();
    await pass(SECOND);
    expect(boox.state.drive).toBe('asked');
    expect(boox.place.readBefore).toBe(last);
  });
});

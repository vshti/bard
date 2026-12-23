/**
 * Plan 1.6.1: random lives of 2 or 3 devices that share a book, while its
 * folder changes, lengths are guessed or real, and connections come and go. At
 * the end every device stands where the newest listening was. `SIM_RUNS` and
 * `SIM_SEED` run more of them; a failure names its seed.
 *
 * Plan 3.1: in the second kind of life the first device is the Android phone.
 * Off screen a stand-in for the native part owns the place. Bard can be killed
 * between every two steps of handing over, saving, sending, giving back and
 * acknowledging, and an upload can hang and land after a native write.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { IndexEntry } from '../../../src/core/library/index';
import { listenedAtOf, type ProgressRecord } from '../../../src/core/sync/records';
import type { AppDataStore } from '../../../src/core/sync/syncEngine';
import type { Handoff, NativeReturn } from '../../../src/platform/capacitor/bridge';
import { attempt } from '../sync/nativePart';
import { BOOK, Drive, Kv, MIN, PROGRESS, at, device, settle } from './placeDevices';

const RUNS = Number(process.env.SIM_RUNS ?? 200);
const SEED = Number(process.env.SIM_SEED ?? 1);
const STEPS = 40;

/** mulberry32 */
function random(seed: number) {
  let a = seed * 0x9e3779b1;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (p: number) => next() < p, int: (n: number) => Math.floor(next() * n), of: <T>(list: T[]) => list[Math.floor(next() * list.length)]! };
}

type Entry = { partFileId: string; partOffsetMs: number; at: number };
const entriesOf = (r: ProgressRecord): Entry[] =>
  [{ ...r, listenedAt: listenedAtOf(r) }, ...(r.pendingConflict ?? [])].map((e) => ({
    partFileId: e.partFileId,
    partOffsetMs: e.partOffsetMs,
    at: Date.parse(e.listenedAt),
  }));
const newest = (list: Entry[]) => list.reduce((a, b) => (b.at > a.at ? b : a));

async function live(seed: number, withPhone = false): Promise<void> {
  vi.clearAllTimers(); // of the life before
  at(0);
  const r = random(seed);
  const drive = new Drive();
  const lengths = new Map<string, number>();
  let made = 0;
  let now = 0;
  const add = () => {
    const id = `f${++made}`;
    lengths.set(id, (20 + r.int(60)) * MIN);
    return id;
  };
  const folder = [add(), add(), add()];
  const log: string[] = [];
  const heard = new Set<string>(); // every place where somebody stopped
  let last: Entry | null = null;

  const entry = (ids: string[], guessed: boolean): IndexEntry => {
    const parts = ids.map((fileId) => ({ fileId, durationMs: Math.round(lengths.get(fileId)! * (guessed ? r.of([0.5, 0.8, 1.5, 2]) : 1)) }));
    let startMs = 0;
    const chapters = parts.map((p) => ({ title: p.fileId, startMs: (startMs += p.durationMs) - p.durationMs }));
    return { bookId: BOOK, partsKey: ids.join(), meta: { title: BOOK }, parts, chapters, ...(guessed ? { unread: true, durationEstimated: true } : {}) };
  };

  // What a device uploads never goes back behind what Drive had. Kept here, as sync takes an error for a lost connection.
  const wrong: string[] = [];
  const put = drive.put;
  /** The phone's own upload is late: Drive can't refuse it, so its newer place must go again. */
  let late = false;
  drive.put = async (name, text) => {
    const before = drive.files.get(name);
    if (before && !late) {
      const [was, is] = [before.text, text].map((t) => newest(entriesOf(JSON.parse(t) as ProgressRecord))) as [Entry, Entry];
      const same = is.partFileId === was.partFileId && Math.abs(is.partOffsetMs - was.partOffsetMs) <= 30_000;
      if (is.at < was.at && !same) wrong.push(`an upload dropped the newest place, ${was.partFileId}@${was.partOffsetMs / MIN}`);
    }
    for (const e of entriesOf(JSON.parse(text) as ProgressRecord))
      if (e.partOffsetMs !== 0 && !heard.has(`${e.partFileId}@${e.partOffsetMs}`)) wrong.push(`nobody stopped at ${e.partFileId}@${e.partOffsetMs / MIN}`);
    return put(name, text);
  };

  const start = (id: string, kv = new Kv(), store: AppDataStore = drive) => ({
    id,
    kv,
    known: [...folder],
    d: device(store, id, { kv, lookAgain: async () => entry(folder, r.chance(0.1)) }),
  });
  type Sim = ReturnType<typeof start>;
  const devices = Array.from({ length: 2 + r.int(2) }, (_, i) => start(`d${i}`));

  /** As far as it goes: an upload that hangs is not waited for. */
  const flush = async (s: Sim) => {
    void s.d.sync.flush();
    await settle();
  };

  const relaunch = async (s: Sim, offline: boolean, fresh: boolean) => {
    if (s === devices[0]) phone?.kill();
    const next = start(s.id, s.kv, phone && s === devices[0] ? phone.store : drive);
    next.known = fresh && !offline ? [...folder] : s.known;
    next.d.net.offline = offline;
    Object.assign(s, next);
    if (s === devices[0]) phone?.guard();
    if (offline) s.d.controller['lookAgain' as never] = (async () => null) as never;
    await s.d.open(entry(s.known, offline ? r.chance(0.5) : r.chance(0.2)));
    await settle();
  };

  /** Where somebody stops who plays on from here. `from`: the place before Play, which can jump back a little. */
  const further = (files: string[], here: { part: number; ms: number }, from = here) => {
    let { part, ms } = here;
    const length = () => lengths.get(files[part]!)!;
    ms = Math.min(ms, length() - MIN) + (2 + r.int(30)) * MIN;
    while (ms >= length() - 1_000) {
      if (part === files.length - 1) ms = length() - MIN - r.int(9_000);
      else [ms, part] = [Math.max(MIN, ms - length()), part + 1];
    }
    now += 1 + r.int(30);
    at(now);
    if (part === from.part && Math.abs(ms - from.ms) < 1) ms += 1_000; // sound always moves on
    ms = (ms / MIN) * MIN; // as `hear` rounds it
    const partFileId = files[part]!;
    heard.add(`${partFileId}@${ms}`);
    last = { partFileId, partOffsetMs: ms, at: Date.now() };
    return { part, ms };
  };

  const listen = async (s: Sim) => {
    const { d } = s;
    if (!d.player.sources.length || d.state().awaitingDecision) return;
    const from = { part: d.player.part, ms: d.player.ms };
    await d.controller.togglePlay();
    await settle();
    if (d.player.state !== 'playing') return;
    const { part, ms } = further(d.player.sources.map((x) => x.fileId), { part: d.player.part, ms: d.player.ms }, from);
    d.player.hear(part, ms / MIN);
    expect(d.player.ms).toBe(ms);
    d.player.pause();
    await settle();
    log.push(`${s.id} heard ${d.player.sources[part]!.fileId}@${ms / MIN}`);
  };

  const phone = withPhone ? phoneOf(devices[0]!) : null;
  /** The first device, as the web code and the native part of one Android app. */
  function phoneOf(s: Sim) {
    type Given = Pick<NativeReturn, 'bookId' | 'known' | 'kept'>;
    type Stored = Given & { handoff: Pick<Handoff, 'device' | 'book' | 'record' | 'base' | 'unsent' | 'question'>; full: boolean };
    /** On the phone's disk: it outlives every kill. */
    let disk: Stored | null = null;
    let owner: 'screens' | 'native' = 'screens';
    let alive = true;
    let hangs = false;
    let held: Array<(lands: boolean) => Promise<void>> = [];

    /** Uploads of the screens. One that hangs lands later, also when Bard is gone, or never. */
    const store: AppDataStore = {
      get: drive.get,
      del: drive.del,
      list: drive.list,
      put: (name, text) => {
        if (owner === 'native') wrong.push('the screens sent a place while the native part owned it');
        if (!hangs) return drive.put(name, text);
        return new Promise((resolve, reject) => {
          const others = () => (drive.files.has(name) && drive.record().deviceId !== s.id ? drive.files.get(name)!.version : null);
          const before = others();
          held.push(async (lands) => {
            // Over another device's newer record it would be the gap known since Plan 1.5 (N2).
            if (!lands || others() !== before) return reject(new TypeError('Failed to fetch'));
            late = true;
            const sent = drive.put(name, text);
            late = false;
            resolve(await sent);
            log.push(`late upload lands`);
          });
        });
      },
    };
    const release = async (lands: boolean) => {
      hangs = false;
      while (held.length) {
        const all = held;
        held = [];
        for (const end of all) await end(lands);
        await settle();
      }
    };

    /** The process ends. What was on its way in it changes nothing on the phone any more. */
    const kill = () => {
      s.d.net.offline = true;
      const kv = new Kv();
      for (const [k, v] of s.kv.map) kv.map.set(k, structuredClone(v));
      s.kv = kv;
      alive = false;
    };
    const guard = () => {
      s.d.sync.setUploadGate(async () => owner === 'screens');
      alive = true;
    };
    const launch = () => {
      const { known } = s;
      Object.assign(s, start(s.id, s.kv, store), { known });
      guard();
    };

    const handOver = async () => {
      const { sync, state } = s.d;
      const handed = await sync.handOver(BOOK);
      const parts = s.known.map((fileId) => ({ fileId, durationMs: lengths.get(fileId)! }));
      const question = state().awaitingDecision || !!handed.record?.pendingConflict?.length;
      const book = { id: BOOK, title: BOOK, author: '', read: true, parts, chapters: [] };
      disk = structuredClone({ bookId: BOOK, handoff: { device: { id: s.id, name: s.id }, book, ...handed, question }, known: null, kept: null, full: false });
    };

    const leave = async () => {
      const word = r.chance(0.7);
      if (word) {
        const settled = s.d.sync.settled(12_000);
        await vi.advanceTimersByTimeAsync(held.length ? 12_000 : 0);
        await settled;
        await handOver();
      }
      owner = 'native';
      log.push(`${s.id} leaves the screen${word ? '' : ' without a word'}${held.length ? ', an upload hangs' : ''}`);
    };

    const nativeListen = () => {
      if (!disk) return;
      const files = disk.handoff.book.parts.map((p) => p.fileId);
      // Play after a long pause looks in Drive first.
      const file = drive.files.get(PROGRESS);
      const here = () => disk!.kept ?? disk!.known?.record ?? disk!.handoff.record;
      const mine = here();
      if (file && !s.d.net.offline && !disk.handoff.question && !disk.full && r.chance(0.5)) {
        const record = JSON.parse(file.text) as ProgressRecord;
        const there = newest(entriesOf(record));
        const time = mine ? Date.parse(mine.listenedAt!) : -Infinity;
        const same = mine?.partFileId === there.partFileId && Math.abs(mine.partOffsetMs - there.partOffsetMs) <= 30_000;
        if (there.at > time && !same) {
          if (!files.includes(there.partFileId)) disk.full = true;
          else {
            Object.assign(disk, { known: { record, version: file.version }, kept: null });
            log.push(`native moves to ${there.partFileId}@${there.partOffsetMs / MIN}`);
            const { part, ms } = further(files, { part: files.indexOf(there.partFileId), ms: there.partOffsetMs });
            return nativeSave(files, part, ms);
          }
        }
      }
      const from = here();
      const index = from ? files.indexOf(from.partFileId) : 0;
      if (index < 0) return;
      const { part, ms } = further(files, { part: index, ms: from?.partOffsetMs ?? 0 });
      nativeSave(files, part, ms);
    };
    const nativeSave = (files: string[], part: number, ms: number) => {
      const base = disk!.known ? disk!.known.version : disk!.handoff.base;
      const place = { partFileId: files[part]!, partOffsetMs: ms, bookPositionMs: ms };
      disk!.kept = { ...place, speed: 1, finished: false, listenedAt: new Date().toISOString(), base };
      log.push(`native heard ${files[part]}@${ms / MIN}`);
    };

    const nativeSend = async () => {
      if (!disk || disk.full) return;
      const file = s.d.net.offline ? 'unreachable' : (drive.files.get(PROGRESS) ?? null);
      const result = attempt(disk.handoff, disk.known, disk.kept, file, new Date().toISOString());
      log.push(`native: ${result.action}`);
      if (result.action === 'keep') disk.full = true;
      if (result.action !== 'write') return;
      const { version } = await drive.put(PROGRESS, JSON.stringify(result.record));
      // Killed before it could note that: it still has the place, on the old version.
      if (r.chance(0.2)) return void log.push('native killed after sending');
      Object.assign(disk, { known: { record: result.record, version }, kept: null });
    };

    const comeBack = async () => {
      const given = disk && structuredClone({ bookId: BOOK, known: disk.known, kept: disk.kept });
      for (let killed = r.int(3); ; killed--) {
        if (!alive || r.chance(0.3)) {
          kill();
          launch();
        }
        s.d.net.offline = r.chance(0.2);
        if (r.chance(0.1)) void s.d.sync.flush(); // under way as the return comes
        if (given) await s.d.sync.takeBack(given);
        log.push(`${s.id} takes back${s.d.net.offline ? ' offline' : ''}`);
        if (killed <= 0) break;
        // The screens go on, and are killed before the native part hears that it may forget.
        owner = 'screens';
        if (r.chance(0.5)) await flush(s);
        if (r.chance(0.5)) {
          await s.d.open(entry(s.known, false));
          await settle();
          if (r.chance(0.6)) await listen(s);
        }
        kill();
        owner = 'native';
      }
      owner = 'screens';
      if (disk) Object.assign(disk, { known: null, kept: null, full: true });
      await s.d.open(entry(s.known, r.chance(0.2)));
      await settle();
      await flush(s);
      if (r.chance(0.9)) await handOver();
    };

    launch();
    return {
      /** One step of the phone's own; false when it does what every device does. */
      async step(): Promise<boolean> {
        const what = r.int(10);
        if (held.length && what === 0) {
          await release(r.chance(0.7));
          return true;
        }
        if (owner === 'screens') {
          if (what === 1 && !held.length) {
            hangs = true;
            return false;
          }
          if (what < 7) return false;
          await leave();
        } else if (what < 4) nativeListen();
        else if (what < 7) await nativeSend();
        else if (what === 7) {
          s.d.net.offline = !s.d.net.offline;
        } else if (what === 8) {
          if (alive && r.chance(0.5)) {
            await flush(s);
            log.push('the screens wake up');
          } else kill();
        } else await comeBack();
        return true;
      },
      kill,
      guard,
      store,
      handOver,
      async end() {
        await release(r.chance(0.7));
        if (owner === 'native') await comeBack();
      },
    };
  }

  try {
    for (const s of devices) await relaunch(s, false, true);
    for (let i = 0; i < STEPS; i++) {
      now += r.of([0, 1, 5, 60, 600]);
      at(now);
      const s = r.of(devices);
      const own = s === devices[0] ? phone : null;
      if (own && (await own.step())) {
        await settle();
        expect(wrong).toEqual([]);
        continue;
      }
      const what = r.int(10);
      if (what < 4) await listen(s);
      else if (what < 6) {
        const offline = r.chance(0.3);
        log.push(`${s.id} starts${offline ? ' offline' : ''}`);
        await relaunch(s, offline, r.chance(0.6));
      } else if (what === 6) {
        s.d.net.offline = !s.d.net.offline;
        if (!s.d.net.offline) await flush(s);
        log.push(`${s.id} ${s.d.net.offline ? 'offline' : 'online'}`);
      } else if (what === 7) {
        log.push(`${s.id} comes back`);
        await s.d.controller.recheck();
      } else if (what === 8) {
        s.d.controller.setSpeed(r.of([1, 1.5, 2]));
        await s.d.controller.saveIfChanged();
        log.push(`${s.id} speed`);
      } else {
        const change = r.int(3);
        if (change === 0) folder.splice(r.int(folder.length + 1), 0, add());
        else if (change === 1 && folder.length > 2) folder.splice(r.int(folder.length), 1);
        else folder.push(folder.splice(r.int(folder.length), 1)[0]!);
        log.push(`folder ${folder.join()}`);
      }
      await settle();
      if (own && r.chance(0.9)) await own.handOver();
      expect(wrong).toEqual([]);
    }

    await phone?.end();
    for (const s of devices) {
      s.d.net.offline = false;
      await flush(s);
      await settle();
    }
    for (const s of devices) {
      now += 1;
      at(now);
      await relaunch(s, false, true);
      expect(wrong).toEqual([]);
      const place = last as Entry | null;
      if (!place || !folder.includes(place.partFileId)) continue;
      const { player } = s.d;
      expect(player.sources[player.part]!.fileId, `${s.id}: file`).toBe(place.partFileId);
      expect(Math.abs(player.ms - place.partOffsetMs), `${s.id}: time in the file`).toBeLessThanOrEqual(30_000);
    }
  } catch (err) {
    throw new Error(`seed ${seed}: ${(err as Error).message}\n${log.join('\n')}`);
  }
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it(`every device ends where the newest listening was (${RUNS} lives)`, { timeout: 600_000 }, async () => {
  for (let seed = SEED; seed < SEED + RUNS; seed++) await live(seed);
});

it(`also when one is a phone whose native part takes over off screen (${RUNS} lives)`, { timeout: 600_000 }, async () => {
  for (let seed = SEED; seed < SEED + RUNS; seed++) await live(seed, true);
});

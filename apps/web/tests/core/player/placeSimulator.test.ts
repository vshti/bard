/**
 * Plan 1.6.1: random lives of 2 or 3 devices that share a book, while its
 * folder changes, lengths are guessed or real, and connections come and go. At
 * the end every device stands where the newest listening was. `SIM_RUNS` and
 * `SIM_SEED` run more of them; a failure names its seed.
 *
 * Plan 3.1: in the second kind of life the first device is the Android phone.
 * Off screen a stand-in for the native part owns the place. Bard can be killed
 * between every two steps of handing over, saving, sending, giving back and
 * acknowledging, and an upload can hang and land after a native write. What it
 * gives back can come at any moment of a look. After every step the last place
 * listened to on the phone must still be somewhere.
 *
 * Some lives ask instead of following. Some are the phone's alone: there the
 * finished mark must end as it was last set, which between devices has rules of
 * its own.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { IndexEntry } from '../../../src/core/library/index';
import { samePlace } from '../../../src/core/sync/place';
import { listenedAtOf, type ProgressRecord } from '../../../src/core/sync/records';
import { RemoteMovedError, type AppDataStore } from '../../../src/core/sync/syncEngine';
import type { Handoff, KeptPlace, NativeReturn } from '../../../src/platform/capacitor/bridge';
import { attempt } from '../sync/nativePart';
import { BOOK, Drive, Kv, MIN, PROGRESS, START, at, device, settle } from './placeDevices';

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
const recordsIn = (text: string | undefined): Entry[] => (text ? entriesOf(JSON.parse(text) as ProgressRecord) : []);
const newest = (list: Entry[]) => list.reduce((a, b) => (b.at > a.at ? b : a));

async function live(seed: number, withPhone = false): Promise<void> {
  vi.clearAllTimers(); // of the life before
  at(0);
  const r = random(seed);
  const follow = r.chance(0.7);
  /** Only the phone is used. */
  const alone = withPhone && r.chance(0.25);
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
  let lastOn = '';
  /** The last place listened to on the phone, until it was offered as Undo there, or answered by somebody. */
  let ours: Entry | null = null;
  /** The finished mark last set in a life of the phone alone; null: not to be told. */
  let flag: boolean | null = false;
  /** Whether every device must show the mark Drive has. A question can hold one back; so can a late upload, see below. */
  let flagsAgree = follow;
  /** An upload of a process that is gone landed: a later one can't know of it, nor delete it after Forget. */
  let orphan = false;

  /** 30 s or less apart, by the real lengths. */
  const same = (a: Entry, b: Entry) => {
    const book = { parts: folder.map((fileId) => ({ fileId, durationMs: lengths.get(fileId)! })), read: true };
    return samePlace({ ...a, bookPositionMs: 0 }, { ...b, bookPositionMs: 0 }, book);
  };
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
    if (before && !late && last) {
      const [was, is] = [before.text, text].map((t) => newest(recordsIn(t))) as [Entry, Entry];
      if (is.at < was.at && !same(is, was)) wrong.push(`an upload dropped the newest place, ${was.partFileId}@${was.partOffsetMs / MIN}`);
    }
    // Another device that had it before its eyes, and answered.
    const { deviceId } = JSON.parse(text) as ProgressRecord;
    const held = (t: string) => recordsIn(t).some((e) => ours && same(e, ours));
    if (before && deviceId !== 'd0' && held(before.text) && !held(text)) ours = null;
    for (const e of recordsIn(text))
      if (e.partOffsetMs !== 0 && !heard.has(`${e.partFileId}@${e.partOffsetMs}`)) wrong.push(`nobody stopped at ${e.partFileId}@${e.partOffsetMs / MIN}`);
    if (process.env.SIM_SHOW) log.push(`  put ${text}`);
    return put(name, text);
  };

  const start = (id: string, kv = new Kv(), store: AppDataStore = drive) => {
    const d = device(store, id, { follow, kv, lookAgain: async () => entry(folder, r.chance(0.1)) });
    // Offered as Undo: what comes of it is the user's choice.
    if (id === 'd0') d.controller.moved.subscribe((m) => m?.previous && ours && same({ ...m.previous, at: 0 }, ours) && (ours = null));
    return { id, kv, known: [...folder], d };
  };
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

  /** Timers ran: the clock never goes back. */
  const later = () => (now = Math.max(now, Math.ceil((Date.now() - START) / MIN)));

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
    while (heard.has(`${files[part]}@${ms}`)) ms = ((ms - 1_000) / MIN) * MIN; // to the millisecond is never the same twice
    return { part, ms };
  };
  /** Somebody stopped here just now. */
  const stopped = (id: string, partFileId: string, partOffsetMs: number) => {
    heard.add(`${partFileId}@${partOffsetMs}`);
    last = { partFileId, partOffsetMs, at: Date.now() };
    lastOn = id;
    if (id === 'd0') ours = last;
  };

  /** The user's own choice counts as listening from the moment it is stored; its upload can hang. */
  const chosen = async (s: Sim, choosing: Promise<unknown>) => {
    let failed: unknown;
    choosing.catch((err: unknown) => (failed = err));
    await settle();
    if (failed) throw failed;
    const local = s.d.local();
    if (local?.deviceId === s.id && local.listenedAt === new Date().toISOString()) stopped(s.id, local.partFileId, local.partOffsetMs);
  };

  /** Answers the question on screen, as `ConflictHost` does. */
  const answer = async (s: Sim) => {
    const { controller, sync, asked } = s.d;
    const q = asked()!;
    const places = q.kind === 'conflict' ? [...q.entries, ...(q.ownLatest ? [q.ownLatest] : [])] : [q.remote, ...(q.local ? [q.local] : [])];
    const hidden = s.id === 'd0' && ours && !places.some((e) => same({ ...e, at: 0 }, ours!)) ? ours : null;
    const token = controller.decisionToken()!;
    if (q.kind === 'other-device') await controller.choose(q.local && r.chance(0.5) ? q.local : q.remote, token);
    else {
      const choice = r.of(q.entries);
      const { bookPositionMs, partFileId, partOffsetMs } = choice;
      try {
        const record = await sync.resolve(BOOK, { bookPositionMs, partFileId, partOffsetMs });
        await controller.choose({ ...q.record, ...choice, updatedAt: choice.listenedAt, record }, token);
      } catch (err) {
        if (!(err instanceof RemoteMovedError)) throw err;
        await controller.askAgain(token);
      }
    }
    const now = s.d.local();
    if (hidden && !asked() && !same({ ...now, at: 0 }, hidden)) wrong.push(`an answer was taken, though ${hidden.partFileId}@${hidden.partOffsetMs / MIN} was not among the places shown`);
    if (!asked() && s.id === 'd0') ours = null; // chosen away, or it is listening from now on
    log.push(`${s.id} answers${asked() ? ', and is asked again' : ''}`);
  };

  const listen = async (s: Sim) => {
    const { d } = s;
    if (d.asked()) {
      now += 1; // later than what was asked about
      at(now);
      await chosen(s, answer(s));
    }
    if (!d.player.sources.length || d.state().awaitingDecision) return;
    const undo = d.moved()?.previous;
    if (undo && r.chance(0.2)) {
      now += 1;
      at(now);
      await chosen(s, d.controller.undoMove());
      log.push(`${s.id} goes back to ${undo.partFileId}@${undo.partOffsetMs / MIN}`);
      if (d.state().awaitingDecision) return;
    }
    const from = { part: d.player.part, ms: d.player.ms };
    await d.controller.togglePlay();
    await settle();
    if (d.player.state !== 'playing') return;
    const { part, ms } = further(d.player.sources.map((x) => x.fileId), { part: d.player.part, ms: d.player.ms }, from);
    stopped(s.id, d.player.sources[part]!.fileId, ms);
    d.player.hear(part, ms / MIN);
    expect(d.player.ms).toBe(ms);
    d.player.pause();
    await settle();
    log.push(`${s.id} heard ${d.player.sources[part]!.fileId}@${ms / MIN}`);
  };

  const phone = withPhone ? phoneOf(devices[0]!) : null;
  /** The first device, as the web code and the native part of one Android app. */
  function phoneOf(s: Sim) {
    type Given = Pick<NativeReturn, 'bookId' | 'known' | 'kept'> & { from: KeptPlace | null };
    type Stored = Given & { handoff: Pick<Handoff, 'device' | 'book' | 'record' | 'base' | 'unsent' | 'question'>; full: boolean };
    /** On the phone's disk: it outlives every kill. */
    let disk: Stored | null = null;
    let owner: 'screens' | 'native' = 'screens';
    let alive = true;
    let hangs = false;
    /** How long the native part takes to say who owns the book. */
    let answersIn = 0;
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
          const others = () => (drive.files.has(name) && (drive.record().deviceId !== s.id || drive.record().pendingConflict) ? drive.files.get(name)!.version : null);
          const before = others();
          const from = s.d;
          held.push(async (lands) => {
            // Over another device's newer record it would be the gap known since Plan 1.5 (N2).
            if (!lands || others() !== before) return reject(new TypeError('Failed to fetch'));
            // Drive can't refuse an old mark either. At the same place nothing sends the newer one again (N2, as on the web).
            const [was, is] = [drive.files.get(name)?.text, text].map((t) => t && (JSON.parse(t) as ProgressRecord).finished);
            if (was !== is || is !== flag) [flag, flagsAgree] = [null, false];
            if (from !== s.d || !alive) orphan = true;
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
      s.d.sync.setUploadGate(async () => {
        if (answersIn) await new Promise((resolve) => setTimeout(resolve, answersIn));
        return owner === 'screens';
      });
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
      const { parts } = entry(s.known, r.chance(0.3));
      const question = state().awaitingDecision || !!handed.record?.pendingConflict?.length;
      const book = { id: BOOK, title: BOOK, author: '', read: true, parts, chapters: [] };
      disk = structuredClone({ bookId: BOOK, handoff: { device: { id: s.id, name: s.id }, book, ...handed, question }, known: null, kept: null, from: null, full: false });
    };

    const leave = async () => {
      const word = r.chance(0.7);
      if (word) {
        const settled = s.d.sync.settled(12_000);
        await vi.advanceTimersByTimeAsync(held.length ? 12_000 : 0);
        later();
        await settled;
        await handOver();
      }
      // What it goes on with then is from before: a mark taken away since comes back.
      else if (!flag) flag = null;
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
        if (there.at > time && !(mine && same({ ...mine, at: time }, there))) {
          if (!files.includes(there.partFileId)) disk.full = true;
          else {
            const { record: _before, ...rest } = { record: null, ...disk };
            const from = mine && { ...mine, listenedAt: listenedAtOf(mine as ProgressRecord), base: version() };
            disk = { ...rest, known: { record, version: file.version }, kept: null, from };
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
      const end = files.length - 1;
      if (r.chance(0.1)) nativeSave(files, end, lengths.get(files[end]!)!, true);
      else nativeSave(files, part, ms);
    };
    const version = () => (disk!.known ? disk!.known.version : disk!.handoff.base);
    const nativeSave = (files: string[], part: number, ms: number, end = false) => {
      const { known, kept, handoff } = disk!;
      const before = handoff.book.parts.slice(0, part).reduce((sum, p) => sum + p.durationMs, 0);
      const place = { partFileId: files[part]!, partOffsetMs: ms, bookPositionMs: before + ms };
      const finished = end || !!(kept ?? known?.record ?? handoff.record)?.finished;
      disk!.kept = { ...place, speed: 1, finished, listenedAt: new Date().toISOString(), base: version() };
      if (end) flag = true;
      stopped(s.id, files[part]!, ms);
      log.push(`native heard ${files[part]}@${ms / MIN}${finished ? ', finished' : ''}`);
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
      const moved = disk?.from ?? null;
      for (let killed = r.int(3); ; killed--) {
        if (!alive || r.chance(0.3)) {
          kill();
          launch();
        }
        s.d.net.offline = r.chance(0.2);
        if (r.chance(0.1)) void s.d.sync.flush(); // under way as the return comes
        /** The screens look already, or open the book, and the answer who owns it can be slow. */
        let looking: Promise<unknown> | null = null;
        /** In the library, at the same moment. */
        const marks = r.chance(0.1) ? r.chance(0.5) : null;
        if (marks !== null) {
          // The mark can go on another device's later place, as this phone's: the earlier one is then not offered.
          if (last !== ours) ours = null;
          void s.d.sync.setFinished(BOOK, marks);
          flag = null;
          for (let i = r.int(15); i > 0; i--) await Promise.resolve();
        } else if (r.chance(0.6)) {
          if (r.chance(0.3)) answersIn = r.of([10, 4_000, 20_000]);
          if (r.chance(0.3)) void s.d.sync.flush();
          looking = s.d.controller.currentBookId && r.chance(0.8) ? s.d.controller.recheck() : s.d.open(entry(s.known, false));
          if (answersIn) await vi.advanceTimersByTimeAsync(r.int(answersIn));
          for (let i = r.int(80); i > 0; i--) await Promise.resolve();
        }
        if (given) await s.d.sync.takeBack(given);
        if (looking) {
          owner = 'screens'; // it hears that all was taken
          await vi.advanceTimersByTimeAsync(answersIn && 90_000);
          later();
          answersIn = 0;
          await settle();
        }
        log.push(`${s.id} takes back${s.d.net.offline ? ' offline' : ''}${looking ? ' during a look' : ''}`);
        await settle();
        check('taken back');
        if (s.d.asked() && r.chance(0.5)) {
          owner = 'screens';
          await listen(s);
        }
        if (killed <= 0) break;
        // The screens go on, and are killed before the native part hears that it may forget.
        owner = 'screens';
        if (r.chance(0.5)) await flush(s);
        if (r.chance(0.5)) {
          void s.d.open(entry(s.known, false));
          await settle();
          if (r.chance(0.6)) await listen(s);
        }
        kill();
        owner = 'native';
      }
      owner = 'screens';
      if (disk) Object.assign(disk, { known: null, kept: null, from: null, full: true });
      // The bar offers where the native part was before it moved.
      if (moved && ours && same({ ...moved, at: 0 }, ours)) ours = null;
      void s.d.open(entry(s.known, r.chance(0.2)));
      await settle();
      await flush(s);
      if (r.chance(0.9)) await handOver();
    };

    /** Where a place of the phone can be. */
    const holds = (): Entry[] => {
      const kv = (key: string) => s.kv.map.get(key);
      const queued = kv(`syncq/${PROGRESS}`) as { text: string } | undefined;
      const local = kv(PROGRESS.replace('.json', '')) as ProgressRecord | undefined;
      const known = disk && entriesOf((disk.known ?? disk.handoff).record ?? ({ partFileId: '' } as ProgressRecord));
      return [
        ...(local ? entriesOf(local) : []),
        ...recordsIn(queued?.text),
        ...recordsIn(drive.files.get(PROGRESS)?.text),
        ...(owner === 'native' ? [...(known ?? []), ...[disk?.kept, disk?.from].flatMap((p) => (p ? [{ ...p, at: 0 }] : []))] : []),
      ];
    };
    /** The last place listened to on the phone is not gone. */
    const check = (when: string) => {
      if (ours && !holds().some((e) => same(e, ours!))) {
        throw new Error(`${when}: ${ours.partFileId}@${ours.partOffsetMs / MIN}, listened to on the phone, is nowhere`);
      }
    };

    launch();
    return {
      check,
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
      const s = alone ? devices[0]! : r.of(devices);
      const own = s === devices[0] ? phone : null;
      if (own && (await own.step())) {
        await settle();
        expect(wrong).toEqual([]);
        own.check(`step ${i}`);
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
        void s.d.controller.recheck();
      } else if (what === 8 && r.chance(0.5)) {
        if (s.d.state().awaitingDecision || !s.d.player.sources.length) continue;
        const finished = r.chance(0.6);
        now += 1;
        at(now);
        if (r.chance(0.7)) await s.d.controller.markFinished(finished);
        else {
          await s.d.sync.setFinished(BOOK, finished); // in the library
          await relaunch(s, s.d.net.offline, false);
        }
        flag = finished;
        log.push(`${s.id} ${finished ? 'finished' : 'not finished'}`);
      } else if (alone && what === 9 && r.chance(0.5)) {
        if (s.d.net.offline) continue;
        await s.d.sync.forget(BOOK);
        await s.d.open(entry(s.known, false));
        [last, ours, flag] = [null, null, false];
        log.push(`${s.id} forgets the book`);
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
      expect(wrong).toEqual([]);
      phone?.check(`step ${i}`);
      if (own && r.chance(0.9)) await own.handOver();
    }

    await phone?.end();
    for (const s of devices) {
      s.d.net.offline = false;
      await flush(s);
      phone?.check(`${s.id} sends all`);
    }
    for (const s of devices) {
      now += 1;
      at(now);
      await relaunch(s, false, true);
      expect(wrong).toEqual([]);
      phone?.check(`${s.id} opens`);
      const place = last as Entry | null;
      if (alone && !place && !orphan) expect(newest([...recordsIn(drive.files.get(PROGRESS)?.text), { partFileId: '', partOffsetMs: 0, at: 0 }]).partOffsetMs, 'a forgotten place').toBe(0);
      const q = s.d.asked();
      if (!q && drive.files.has(PROGRESS)) {
        const saved = [drive.record(), s.d.local()].map((x) => x.finished);
        if (alone && flag !== null) expect(saved, `${s.id}: finished`).toEqual([flag, flag]);
        else if (flagsAgree) expect(saved[1], `${s.id}: finished as in Drive`).toBe(saved[0]);
      }
      if (!place || !folder.includes(place.partFileId)) continue;
      // Under a question nobody answered yet, listening stays on its own device.
      if (s.id !== lastOn && devices.find((x) => x.id === lastOn)!.d.local()?.pendingConflict) continue;
      if (q) {
        const places = q.kind === 'conflict' ? q.entries : [q.remote, ...(q.local ? [q.local] : [])];
        const asked = places.some((e) => same({ ...e, at: 0 }, place));
        expect(asked, `${s.id}: is not asked about ${place.partFileId}@${place.partOffsetMs / MIN}`).toBe(true);
        continue;
      }
      const { player } = s.d;
      expect(player.sources[player.part]!.fileId, `${s.id}: file`).toBe(place.partFileId);
      expect(Math.abs(player.ms - place.partOffsetMs), `${s.id}: time in the file`).toBeLessThanOrEqual(30_000);
    }
  } catch (err) {
    const show = (x: ProgressRecord | undefined) =>
      x && `${[x, ...(x.pendingConflict ?? [])].map((e) => `${e.deviceId}:${e.partFileId}@${e.partOffsetMs / MIN} ${e.listenedAt?.slice(8, 16)}`).join(' + ')}${x.finished ? ' finished' : ''}`;
    const text = (x: unknown) => x && show(JSON.parse((x as { text: string }).text) as ProgressRecord);
    const state = devices.map((s) => `${s.id}: ${show(s.d.local())}, queued ${text(s.kv.map.get(`syncq/${PROGRESS}`))}`);
    log.push(`Drive: ${text(drive.files.get(PROGRESS))}`, ...state);
    throw new Error(`seed ${seed}${follow ? '' : ', asking'}${alone ? ', the phone alone' : ''}: ${(err as Error).message}\n${log.join('\n')}`);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {}); // offline as a forgotten file is to go
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it(`every device ends where the newest listening was (${RUNS} lives)`, { timeout: 600_000 }, async () => {
  for (let seed = SEED; seed < SEED + RUNS; seed++) await live(seed);
});

it(`also when one is a phone whose native part takes over off screen (${RUNS} lives)`, { timeout: 600_000 }, async () => {
  for (let seed = SEED; seed < SEED + RUNS; seed++) await live(seed, true);
});
